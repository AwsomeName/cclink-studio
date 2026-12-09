import { useTabStore } from '../../stores/tab-store'
import { describe, it, expect } from 'vitest'
import { splitHitLine } from './CodexHostFileViewer'
describe('read-only search location', () => {
  it('marks only the requested one-based line and preserves the original text', () => {
    expect(splitHitLine('一\n二\n三', 2)).toEqual(['一\n', '二', '\n三'])
    expect(splitHitLine('x', 1)).toEqual(['', 'x', ''])
    expect(splitHitLine('x', 2)).toBeNull()
  })
})

it('moves an existing read-only file tab to the next chosen hit', () => {
  const workspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'm',
    workspaceId: '/project',
    path: '/project',
  } as const
  const file = {
    serverId: 'm',
    workspaceId: '/project',
    workspacePath: '/project',
    path: '/project/file',
  }
  const options = {
    type: 'remote-file',
    title: 'file',
    icon: '',
    workspaceRef,
    filePath: file.path,
  } as const
  for (const line of [2, 5])
    useTabStore.getState().openTab({ ...options, remoteFile: { ...file, line } })
  const tabs = useTabStore.getState().tabs.filter((tab) => tab.remoteFile?.path === file.path)
  expect(tabs).toHaveLength(1)
  expect(tabs[0]?.remoteFile?.line).toBe(5)
})
