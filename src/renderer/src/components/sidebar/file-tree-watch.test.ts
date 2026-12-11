import { describe, expect, it } from 'vitest'
import { getFileTreeRefreshDirectory, isLoadedFileTreeDirectory } from './file-tree-watch'

describe('getFileTreeRefreshDirectory', () => {
  const workspacePath = '/Users/apple/project'

  it('ignores project state writes that would otherwise refresh the tree continuously', () => {
    expect(
      getFileTreeRefreshDirectory(workspacePath, {
        watchId: 'watch-1',
        event: 'add',
        filePath: `${workspacePath}/.cclink-studio/state/local-owner.json.tmp`,
      }),
    ).toBeNull()
    expect(
      getFileTreeRefreshDirectory(workspacePath, {
        watchId: 'watch-1',
        event: 'change',
        filePath: `${workspacePath}/.git/index`,
      }),
    ).toBeNull()
  })

  it('refreshes only the changed entry parent directory', () => {
    expect(
      getFileTreeRefreshDirectory(workspacePath, {
        watchId: 'watch-1',
        event: 'add',
        filePath: `${workspacePath}/docs/new.md`,
      }),
    ).toBe(`${workspacePath}/docs`)
  })

  it('rejects events outside the active workspace', () => {
    expect(
      getFileTreeRefreshDirectory(workspacePath, {
        watchId: 'watch-1',
        event: 'add',
        filePath: '/Users/apple/other/file.md',
      }),
    ).toBeNull()
  })
})

describe('isLoadedFileTreeDirectory', () => {
  const workspacePath = '/Users/apple/project'
  const tree = [
    {
      name: 'docs',
      path: `${workspacePath}/docs`,
      type: 'directory' as const,
      expanded: false,
      children: [],
    },
    { name: 'tmp', path: `${workspacePath}/tmp`, type: 'directory' as const },
  ]

  it('refreshes the root and directories whose children are loaded, even when collapsed', () => {
    expect(isLoadedFileTreeDirectory(workspacePath, tree, workspacePath)).toBe(true)
    expect(isLoadedFileTreeDirectory(workspacePath, tree, `${workspacePath}/docs`)).toBe(true)
  })

  it('skips directories that were never loaded or are not in the tree', () => {
    expect(isLoadedFileTreeDirectory(workspacePath, tree, `${workspacePath}/tmp`)).toBe(false)
    expect(isLoadedFileTreeDirectory(workspacePath, tree, `${workspacePath}/tmp/a/b`)).toBe(false)
  })
})
