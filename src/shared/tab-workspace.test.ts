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
