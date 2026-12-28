import { expect, it } from 'vitest'
import {
  remoteHostFromKey,
  remoteHostKey,
  remoteHostKeyFromWorkspaceKey,
  remoteWorkspaceRef,
  workspaceRefKey,
} from './workspace-ref'
import { desktopIpc } from './ipc/remote-desktop'

it.each(['cclink', 'codexhost'] as const)('round trips %s with encoded delimiters', (transport) => {
  const endpointId = '上海:Mac/a'
  const ref = remoteWorkspaceRef(
    { endpointId, workspaceId: 'repo/项目:a', path: '/repo' },
    transport,
  )
  expect(remoteHostKeyFromWorkspaceKey(workspaceRefKey(ref))).toBe(remoteHostKey(ref))
  expect(remoteHostFromKey(remoteHostKey(ref))).toEqual({ transport, endpointId })
})
it.each([
  null,
  '/local',
  'global',
  'ssh://host/path',
  'cclink:///project',
  'cclink://a/',
  'codexhost://a/b/c',
  'cclink://%zz/a',
  'cclink://a/%',
])('rejects %s', (key) => {
  expect(remoteHostKeyFromWorkspaceKey(key)).toBeNull()
})
it('bounds desktop lookup keys and accepts only a session UUID for binding', () => {
  expect(desktopIpc.hostTarget.parseArgs(['ssh:x'])).toEqual(['ssh:x'])
  expect(remoteHostFromKey('ssh:x')).toBeUndefined()
  for (const key of ['ssh:', 'cclink:', 'codexhost:' + 'a'.repeat(503)])
    expect(() => desktopIpc.hostTarget.parseArgs([key])).toThrow()
  expect(() => desktopIpc.bindHost.parseArgs(['cclink:host'])).toThrow()
})
