import { expect, it } from 'vitest'
import { isWorkspaceFile, tabMatchesWorkspace } from './tab-workspace'
import { localWorkspaceRef, remoteWorkspaceRef } from './workspace-ref'

const workspaceRef = localWorkspaceRef('/project')
it.each(['production-board', 'product-design'])(
  'allows %s at its own local directory root',
  (type) => {
    const tab = { type, workspaceRef, filePath: workspaceRef.path }
    expect(tabMatchesWorkspace(tab, workspaceRef)).toBe(true)
    expect(tabMatchesWorkspace(tab, workspaceRef.path)).toBe(true)
    expect(tabMatchesWorkspace({ ...tab, filePath: '/project/board' }, workspaceRef)).toBe(true)
    expect(tabMatchesWorkspace(tab, localWorkspaceRef('/other'))).toBe(false)
    expect(tabMatchesWorkspace({ ...tab, filePath: '/project/../other' }, workspaceRef)).toBe(false)
    expect(tabMatchesWorkspace({ ...tab, filePath: '/project2' }, workspaceRef)).toBe(false)
    expect(tabMatchesWorkspace({ ...tab, workspaceRef: undefined }, workspaceRef)).toBe(false)
    const remote = remoteWorkspaceRef({
      endpointId: 'host',
      workspaceId: 'project',
      path: '/project',
    })
    expect(tabMatchesWorkspace({ ...tab, workspaceRef: remote }, remote)).toBe(false)
  },
)
it('keeps the root out of ordinary file tabs', () => {
  expect(isWorkspaceFile('/project', '/project')).toBe(false)
  expect(
    tabMatchesWorkspace({ type: 'editor', workspaceRef, filePath: '/project' }, workspaceRef),
  ).toBe(false)
})

it.each(['codexhost', 'cclink'] as const)(
  'binds App development to the complete %s identity',
  (transport) => {
    const ref = remoteWorkspaceRef(
      { workspaceId: 'ws', endpointId: 'device', path: '/p' },
      transport,
    )
    const tab = { type: 'app-development', workspaceRef: ref }
    expect(tabMatchesWorkspace(tab, ref)).toBe(true)
    expect(tabMatchesWorkspace(tab, { ...ref, path: '/other' })).toBe(false)
    expect(tabMatchesWorkspace(tab, { ...ref, endpointId: 'other' })).toBe(false)
    expect(tabMatchesWorkspace({ ...tab, filePath: '/p' }, ref)).toBe(false)
    expect(tabMatchesWorkspace({ ...tab, workspaceRef: undefined }, ref)).toBe(false)
  },
)

it.each(['codexhost', 'cclink'] as const)(
  'isolates %s design paths, excluding local creation and neighboring modes',
  (transport) => {
    const ref = remoteWorkspaceRef({ workspaceId: 'ws', endpointId: 'host', path: '/p' }, transport)
    const tab = { type: 'product-design', workspaceRef: ref, filePath: '/p/产品设计/零件' }
    expect(tabMatchesWorkspace(tab, ref)).toBe(true)
    expect(tabMatchesWorkspace(tab, { ...ref, path: '/p/产品设计' })).toBe(false)
    expect(tabMatchesWorkspace(tab, { ...ref, endpointId: 'other' })).toBe(false)
    for (const filePath of [undefined, '/p/../other', '/p/./a', '/p2/a', '/p//b'])
      expect(tabMatchesWorkspace({ ...tab, filePath }, ref)).toBe(false)
    for (const type of ['production-board', 'product-shape', 'editor'])
      expect(tabMatchesWorkspace({ ...tab, type }, ref)).toBe(false)
    expect(tabMatchesWorkspace({ ...tab, type: 'product-shape', filePath: undefined }, ref)).toBe(
      false,
    )
  },
)
