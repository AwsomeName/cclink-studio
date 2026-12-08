import { expect, it } from 'vitest'
import { remoteWorkspaceRef } from '../workspace-ref'
import { sameHome, workspaceHome } from './affair'

it('validates both remote transports and compares remote identity independently of path and label', () => {
  const ref = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'workspace', path: '/project' })
  expect(workspaceHome.parse(ref)).toEqual(ref)
  expect(workspaceHome.parse({ ...ref, transport: 'codexhost' }).kind).toBe('remote')
  expect(workspaceHome.safeParse({ ...ref, path: 'relative' }).success).toBe(false)
  expect(sameHome(ref, { ...ref, label: 'new', path: '/moved' })).toBe(true)
  for (const change of [
    { transport: 'codexhost' } as const,
    { endpointId: 'other' },
    { workspaceId: 'other' },
  ])
    expect(sameHome(ref, { ...ref, ...change })).toBe(false)
  expect(sameHome(ref, { kind: 'local', path: ref.path })).toBe(false)
})
