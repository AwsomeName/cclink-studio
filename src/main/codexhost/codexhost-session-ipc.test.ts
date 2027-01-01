import { expect, it, vi } from 'vitest'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import { codexHostWorkspaceIpc } from '../../shared/ipc/codexhost-workspace'
import {
  MAX_CODEXHOST_MESSAGE_LENGTH,
  parseCodexHostModelRef,
  formatCodexHostModelRef,
} from '../../shared/codexhost-session'
import { registerCodexHostSessionIpc } from './codexhost-session-ipc'
const contracts = vi.hoisted(() => new Map<string, IpcInvokeContract<unknown[], unknown>>())
vi.mock('../ipc/trusted-renderer-guard', () => ({
  registerTrustedIpcContract: (contract: IpcInvokeContract<unknown[], unknown>) =>
    contracts.set(contract.channel, contract),
}))
it('accepts bounded Host plugin IDs on create and rejects routes, unsafe IDs and renderer-supplied modes', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.createSession.channel)!.parseArgs
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11',
    workspaceId: '/w',
    path: '/w',
  }
  const list = contracts.get(codexHostWorkspaceIpc.listSessions.channel)!.parseArgs
  for (const probeHarnesses of [true, false, 'refresh']) {
    expect(list([{ ref, probeHarnesses }])).toEqual([{ ref, probeHarnesses }])
  }
  expect(() => list([{ ref, probeHarnesses: { command: 'claude' } }])).toThrow()
  const probe = { ref, probeHarnesses: 'refresh', handoffSessionId: 'ch1:' + 'a'.repeat(43) }
  expect(list([probe])).toEqual([probe])
  expect(() => list([{ ...probe, handoffSessionId: 'raw-thread' }])).toThrow()
  const input = { ref, harness: 'new-ai', text: 'hello' }
  expect(parse([input])).toMatchObject([input])
  const send = contracts.get(codexHostWorkspaceIpc.sendMessage.channel)!.parseArgs
  const existing = { sessionId: 'ch1:' + 'a'.repeat(43), text: 'hello' }
  const grant = crypto.randomUUID()
  for (const [parser, target] of [
    [parse, input],
    [send, existing],
  ] as const) {
    const longDiagnostic = { ...target, text: '日'.repeat(120_000) }
    expect(parser([longDiagnostic])).toEqual([longDiagnostic])
    const maxMessage = { ...target, text: 'a'.repeat(MAX_CODEXHOST_MESSAGE_LENGTH) }
    expect(parser([maxMessage])).toEqual([maxMessage])
    expect(() =>
      parser([{ ...target, text: 'a'.repeat(MAX_CODEXHOST_MESSAGE_LENGTH + 1) }]),
    ).toThrow()
    const withGrants = { ...target, terminalMounts: [grant], terminalSelections: ['selected'] }
    for (const terminalSelections of [
      ['  '],
      ['x'.repeat(8001)],
      Array(9).fill('x'),
      [{ output: 'x' }],
    ])
      expect(() => parser([{ ...target, terminalSelections }])).toThrow()
    expect(parser([withGrants])).toEqual([withGrants])
    for (const terminalMounts of [
      ['pty'],
      [grant, grant],
      [{ grant, output: 'raw' }],
      Array.from({ length: 9 }, () => crypto.randomUUID()),
    ])
      expect(() => parser([{ ...target, terminalMounts }])).toThrow()
  }
  for (const harness of ['', '../bad', 'a'.repeat(129), 'A', 'a--b', 'codexhost/plugin-v1@61']) {
    expect(() => parse([{ ...input, harness }])).toThrow()
  }
  expect(() => parse([{ ...input, permissionModeId: 'override' }])).toThrow()
})

it('accepts only bounded review text and rejects images, relays, paths and privilege overrides', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.startReview.channel)!.parseArgs
  const input = { machineId: '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11', text: 'hello' }
  expect(parse([input])).toEqual([input])
  for (const patch of [
    { text: ' ' },
    { text: 'a'.repeat(16001) },
    { relay: { conversationId: 'agent-default' } },
    { cwd: '/workspace' },
    { images: [] },
    { approvalPolicy: 'never' },
  ])
    expect(() => parse([{ ...input, ...patch }])).toThrow()
})

it('limits steering to the selected CodexHost workspace, exact turn, epoch and plain text', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.steer.channel)!.parseArgs
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'machine',
    workspaceId: '/w',
    path: '/w',
  }
  const input = {
    ref,
    sessionId: 'ch1:' + 'a'.repeat(43),
    turnId: 't',
    epoch: 'e',
    messageId: 'f7bd09ac-b7e9-49b8-97ce-083c77f206f3',
    content: 'hello',
  }
  const resolve = contracts.get(codexHostWorkspaceIpc.resolveDelivery.channel)!.parseArgs
  const receipt = { sessionId: input.sessionId, messageId: input.messageId }
  expect(resolve([receipt])).toEqual([receipt])
  for (const patch of [{ sessionId: 'raw-thread' }, { messageId: 'bad' }, { accepted: true }])
    expect(() => resolve([{ ...receipt, ...patch }])).toThrow()
  const interrupt = contracts.get(codexHostWorkspaceIpc.interrupt.channel)!.parseArgs
  const stop = { ref, sessionId: input.sessionId, turnId: 't', epoch: 'e' }
  expect(interrupt([stop])).toEqual([stop])
  expect(() => interrupt([{ sessionId: 's' }])).toThrow()
  expect(() => interrupt([{ ...stop, epoch: '' }])).toThrow()
  expect(parse([input])).toEqual([input])
  expect(() => parse([{ ...input, sessionId: 'raw-thread' }])).toThrow()
  for (const patch of [
    { ref: { ...ref, transport: 'cclink' } },
    { turnId: '' },
    { epoch: undefined },
    { content: '  ' },
    { content: 'a'.repeat(8193) },
    { messageId: 'bad' },
    { allowUnattended: true },
    { images: [] },
    { method: 'turn/start' },
  ]) {
    expect(() => parse([{ ...input, ...patch }])).toThrow()
  }
})

it('preserves Host request ID types and only accepts bounded strings or safe integers', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.respond.channel)!.parseArgs
  const input = { sessionId: 'ch1:' + 'a'.repeat(43), actionId: 'allowOnce', epoch: 'e' }
  for (const requestId of [-1000004, '-1000004', 0, 42, 'r1']) {
    const args = [{ ...input, requestId }]
    expect(parse(args)).toEqual(args)
  }
  for (const requestId of [
    null,
    false,
    {},
    1.5,
    NaN,
    Infinity,
    2 ** 53,
    '',
    ' ',
    'x'.repeat(513),
  ]) {
    expect(() => parse([{ ...input, requestId }])).toThrow()
  }
})

it('restricts handoff to a scoped session, explicit turn and verified runtime', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.handoff.channel)!.parseArgs
  const input = {
    ref: {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'host',
      workspaceId: '/project',
      path: '/project',
    },
    sessionId: 'ch1:' + 'a'.repeat(43),
    epoch: 'epoch',
    turnId: 'turn-2',
    completedTurnId: 'turn-1',
    target: 'claude-code',
  }
  expect(parse([input])).toEqual([input])
  for (const patch of [
    { target: 'custom' },
    { sessionId: 'other' },
    { completedTurnId: '' },
    { targetModel: 'model' },
    { rebindWatches: true },
    { text: 'send' },
    { allowUnattended: true },
  ]) {
    expect(() => parse([{ ...input, ...patch }])).toThrow()
  }
})

it('accepts bounded seenTurnId updates (including empty baseline) and rejects invalid values', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.updateSession.channel)!.parseArgs
  const sessionId = 'ch1:' + 'a'.repeat(43)
  expect(parse([{ sessionId, seenTurnId: '' }])).toEqual([{ sessionId, seenTurnId: '' }])
  expect(parse([{ sessionId, seenTurnId: 'turn-1' }])).toEqual([
    { sessionId, seenTurnId: 'turn-1' },
  ])
  for (const seenTurnId of ['   ', 'x'.repeat(513), 123, null]) {
    expect(() => parse([{ sessionId, seenTurnId }])).toThrow()
  }
})

it('round trips canonical model references and enforces the same boundary on both writes', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac',
    workspaceId: '/w',
    path: '/w',
  }
  const sessionId = 'ch1:' + 'a'.repeat(43)
  const select = contracts.get(codexHostWorkspaceIpc.selectModel.channel)!.parseArgs
  const create = contracts.get(codexHostWorkspaceIpc.createSession.channel)!.parseArgs
  const list = contracts.get(codexHostWorkspaceIpc.listModels.channel)!.parseArgs
  const draft = { ref, harness: 'custom-ai', text: 'hello' }
  expect(list([{ ref, harness: 'custom-ai', force: true }])).toHaveLength(1)
  expect(() => list([{ ref, harness: '../bad' }])).toThrow()
  expect(() => select([{ ref, sessionId: 'raw', model: 'a' }])).toThrow()
  expect(() => select([{ ref, sessionId, model: 'a', permissionModeId: 'extra' }])).toThrow()
  for (const model of ['provider/model:v1', 'a priority', 'x'.repeat(128) + ' ultrafast']) {
    const parsed = parseCodexHostModelRef(model)!
    expect(formatCodexHostModelRef(parsed)).toBe(model)
    expect(parseCodexHostModelRef(parsed)).toEqual(parsed)
    expect(select([{ ref, sessionId, model }])).toHaveLength(1)
    expect(create([{ ...draft, model }])).toHaveLength(1)
  }
  for (const model of [
    '',
    'a unknown',
    'a priority priority',
    'a\n',
    '\tx',
    'x'.repeat(129),
    'codexhost/plugin-v1@61',
    { id: 'a priority' },
    { id: 'a', serviceTier: 'bad' },
    { id: 'a\r' },
    null,
    [],
  ]) {
    expect(parseCodexHostModelRef(model)).toBeNull()
    expect(() => select([{ ref, sessionId, model }])).toThrow()
    expect(() => create([{ ...draft, model }])).toThrow()
  }
})

it('branchSession accepts only a scoped session and bounded turn', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.branchSession.channel)!.parseArgs
  const request = { sessionId: 'ch1:' + 'a'.repeat(43), turnId: 'turn' }
  expect(parse([request])).toEqual([request])
  for (const change of [
    { sessionId: 'raw' },
    { turnId: ' ' },
    { turnId: 'a'.repeat(513) },
    { cwd: '/tmp' },
    { permissions: ':workspace' },
    { model: 'override' },
    { attachToSource: true },
  ])
    expect(() => parse([{ ...request, ...change }])).toThrow()
  expect(() => parse([request, {}])).toThrow()
})
