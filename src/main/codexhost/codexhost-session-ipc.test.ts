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
  const input = { ref, harness: 'new-ai', text: 'hello' }
  expect(parse([input])).toMatchObject([input])
  for (const harness of ['', '../bad', 'a'.repeat(129), 'A', 'a--b', 'codexhost/plugin-v1@61']) {
    expect(() => parse([{ ...input, harness }])).toThrow()
  }
  expect(() => parse([{ ...input, permissionModeId: 'override' }])).toThrow()
})
