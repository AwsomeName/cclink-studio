import { expect, it, vi } from 'vitest'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import { codexHostWorkspaceIpc } from '../../shared/ipc/codexhost-workspace'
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
  const input = { ref, harness: 'new-ai', text: 'hello' }
  expect(parse([input])).toMatchObject([input])
  const send = contracts.get(codexHostWorkspaceIpc.sendMessage.channel)!.parseArgs
  const existing = { sessionId: 'ch1:' + 'a'.repeat(43), text: 'hello' }
  const grant = crypto.randomUUID()
  for (const [parser, target] of [
    [parse, input],
    [send, existing],
  ] as const) {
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

it('accepts images only inside a bounded relay and rejects paths and privilege overrides', () => {
  registerCodexHostSessionIpc(() => null, { assert: () => {}, isTrusted: () => true })
  const parse = contracts.get(codexHostWorkspaceIpc.startReview.channel)!.parseArgs
  const input = { machineId: '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11', text: 'hello' }
  expect(parse([input])).toEqual([input])
  const image = { id: 'one', name: '1.png', mediaType: 'image/png', size: 3, data: 'AQID' }
  const relay = { conversationId: 'agent-default', images: [image] }
  expect(parse([{ ...input, relay }])).toEqual([{ ...input, relay }])
  for (const patch of [
    { relay: { ...relay, images: Array(6).fill(image) } },
    { relay: { ...relay, images: [{ ...image, data: 'file:///tmp/card.png' }] } },
    { relay: { ...relay, images: [{ ...image, size: 1 }] } },
    { relay: { ...relay, images: [{ ...image, path: '/tmp/card.png' }] } },
    { text: ' ' },
    { text: 'a'.repeat(16001) },
    { relay: { conversationId: 'owner-desk-1' } },
    { relay: { conversationId: 'agent-default', previous: { sessionId: 's' } } },
    { relay: { conversationId: 'agent-default', approvalPolicy: 'never' } },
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
  const queued = { ...input, sameTurnOnly: true }
  expect(parse([queued])).toEqual([queued])
  for (const patch of [
    { sameTurnOnly: false },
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
