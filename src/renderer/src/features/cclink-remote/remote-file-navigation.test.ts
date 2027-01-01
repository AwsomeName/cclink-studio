import { scopeWorkspaceTabSnapshot } from '../../utils/conversation-workspace'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { openRemoteFile, resolveRemoteWorkspaceFilePath } from './remote-file-navigation'

const workspaceRef: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'cclink',
  endpointId: 'agent-1',
  workspaceId: 'workspace-1',
  path: '/home/lc/argus',
}

beforeEach(() => {
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  useTabStore.setState({ tabs: [], activeTabId: null })
})

describe('remote file navigation', () => {
  it('resolves a relative conversation path inside the remote workspace', () => {
    expect(resolveRemoteWorkspaceFilePath(workspaceRef, 'docs/design/需求描述.md')).toBe(
      '/home/lc/argus/docs/design/需求描述.md',
    )
  })

  it('rejects paths that escape the remote workspace', () => {
    expect(resolveRemoteWorkspaceFilePath(workspaceRef, '../secrets.md')).toBeNull()
    expect(resolveRemoteWorkspaceFilePath(workspaceRef, '/etc/passwd')).toBeNull()
    expect(resolveRemoteWorkspaceFilePath(workspaceRef, 'https://example.com/readme.md')).toBeNull()
  })

  it('supports a remote workspace rooted at the filesystem root', () => {
    expect(resolveRemoteWorkspaceFilePath({ ...workspaceRef, path: '/' }, 'docs/readme.md')).toBe(
      '/docs/readme.md',
    )
  })

  it('normalizes Windows paths and keeps them scoped to the workspace', () => {
    const windowsRef = { ...workspaceRef, path: 'C:\\project' }
    expect(resolveRemoteWorkspaceFilePath(windowsRef, 'docs/readme.md')).toBe(
      'C:\\project\\docs\\readme.md',
    )
    expect(resolveRemoteWorkspaceFilePath(windowsRef, 'C:\\other\\readme.md')).toBeNull()
  })

  it('opens a remote-file tab with the current remote workspace identity', () => {
    expect(openRemoteFile(workspaceRef, 'docs/readme.md')).toBe(true)

    expect(useTabStore.getState().tabs).toEqual([
      expect.objectContaining({
        type: 'remote-file',
        title: 'readme.md',
        filePath: '/home/lc/argus/docs/readme.md',
        workspaceRef,
        remoteFile: {
          serverId: 'agent-1',
          workspaceId: 'workspace-1',
          workspacePath: '/home/lc/argus',
          path: '/home/lc/argus/docs/readme.md',
        },
      }),
    ])
  })
})

it('rejects a late file link after the device rebinds the same workspace id to a new root', () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ ...workspaceRef, path: '/new' })
  expect(openRemoteFile(workspaceRef, 'index.html')).toBe(false)
  expect(useTabStore.getState().tabs).toHaveLength(0)
})

function storedFile(root: string, path: string) {
  return {
    id: path,
    title: 'test',
    icon: 'file',
    type: 'remote-file',
    workspaceRef: { ...workspaceRef, path: root },
    remoteFile: {
      serverId: workspaceRef.endpointId,
      workspaceId: workspaceRef.workspaceId,
      workspacePath: root,
      path,
      line: 8,
    },
  }
}
it('rejects stale project roots and noncanonical remote file references before restoring', () => {
  const valid = storedFile(workspaceRef.path, workspaceRef.path + '/index.html')
  const tabs = [
    valid,
    storedFile('/old', '/old/index.html'),
    storedFile(workspaceRef.path, '/etc/index.html'),
    storedFile(workspaceRef.path, workspaceRef.path + '/../index.html'),
  ]
  const scoped = scopeWorkspaceTabSnapshot({ tabs }, new Map(), workspaceRef)
  expect(scoped).toMatchObject({ tabs: [valid] })
  useTabStore.getState().hydrateFromWorkspaceState({ tabs }, { workspaceRef })
  expect(
    useTabStore
      .getState()
      .tabs.filter((t) => t.remoteFile)
      .map((t) => t.id),
  ).toEqual([valid.id])
})
it('restores file identity for legacy HTML mode commands without keeping search line or stale content', () => {
  const tab = storedFile(workspaceRef.path, workspaceRef.path + '/index.html')
  useTabStore
    .getState()
    .hydrateFromWorkspaceState({ tabs: [{ ...tab, initialContent: 'old' }] }, { workspaceRef })
  const restored = useTabStore.getState().tabs.find((t) => t.remoteFile)!
  expect(restored.filePath).toBe(tab.remoteFile.path)
  expect(restored.remoteFile?.line).toBeUndefined()
  expect(restored.initialContent).toBeUndefined()
})

it('does not report a successful file open for the workspace directory itself', () => {
  expect(openRemoteFile(workspaceRef, '.')).toBe(false)
  expect(useTabStore.getState().tabs).toHaveLength(0)
})

it('keeps ordinary writable files separate from view-only node documents', () => {
  const path = 'product/f/node.yaml'
  openRemoteFile(workspaceRef, path)
  const original = useTabStore.getState().activeTabId
  openRemoteFile(workspaceRef, path, { viewOnly: true })
  const viewer = useTabStore.getState().activeTabId
  expect(viewer).not.toBe(original)
  openRemoteFile(workspaceRef, path)
  expect(useTabStore.getState().activeTabId).toBe(original)
  expect(useTabStore.getState().tabs.find((t) => t.id === viewer)?.remoteFile?.viewOnly).toBe(true)
})
