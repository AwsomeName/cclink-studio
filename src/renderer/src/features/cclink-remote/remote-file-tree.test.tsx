// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RemoteFileTree } from './RemoteFileTree'
import { refreshRemoteTree } from './remote-file-navigation'
const ref = {
  kind: 'remote',
  transport: 'cclink',
  endpointId: 'd',
  workspaceId: 'w',
  path: '/repo',
} as const
function tree(name: string) {
  return {
    success: true,
    tree: {
      name: 'repo',
      path: '/repo',
      type: 'directory',
      children: [{ type: 'file', name, path: '/repo/' + name }],
    },
  }
}
const listFileTree = vi.fn()
let el: HTMLElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  el = document.createElement('div')
  root = createRoot(el)
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  listFileTree.mockReset()
  vi.stubGlobal('cclinkStudio', {
    remote: {
      listFileTree,
      getStatus: async () => ({
        state: 'online',
        capabilities: { file: { rename: true, delete: true } },
      }),
    },
  })
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
it('ignores an older root response after refresh from the preview toolbar', async () => {
  let finish!: () => void
  listFileTree
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(tree('old.html'))
        }),
    )
    .mockResolvedValue(tree('new.html'))
  await act(async () => root.render(<RemoteFileTree workspaceRef={ref} />))
  await act(async () => refreshRemoteTree(ref))
  expect(el.textContent).toContain('new.html')
  await act(async () => finish())
  expect(el.textContent).toContain('new.html')
  expect(el.textContent).not.toContain('old.html')
})
it('drops vanished selections and stale actions when the refreshed tree fails', async () => {
  listFileTree.mockResolvedValueOnce(tree('old.html')).mockRejectedValueOnce(Error('offline'))
  await act(async () => root.render(<RemoteFileTree workspaceRef={ref} />))
  await act(async () => el.querySelector<HTMLButtonElement>('.remote-tree-row')!.click())
  expect(el.querySelector('.remote-tree-actions')).not.toBeNull()
  await act(async () => refreshRemoteTree(ref))
  expect(el.textContent).toContain('offline')
  expect(el.querySelector('.remote-tree-actions')).toBeNull()
})

it('drops a pending subdirectory read when the whole tree refreshes', async () => {
  const directory = {
    success: true,
    tree: {
      ...tree('x').tree,
      children: [{ type: 'directory', name: 'docs', path: '/repo/docs' }],
    },
  }
  let finish!: () => void
  listFileTree
    .mockResolvedValueOnce(directory)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(tree('stale.html'))
        }),
    )
    .mockResolvedValueOnce(directory)
  await act(async () => root.render(<RemoteFileTree workspaceRef={ref} />))
  await act(async () => el.querySelector<HTMLButtonElement>('.remote-tree-row')!.click())
  await act(async () => refreshRemoteTree(ref))
  await act(async () => finish())
  expect(el.textContent).not.toContain('stale.html')
})

it('ignores a refresh from a previous project root with the same device and workspace id', async () => {
  listFileTree.mockResolvedValue(tree('current.html'))
  await act(async () => root.render(<RemoteFileTree workspaceRef={ref} />))
  await act(async () => refreshRemoteTree({ ...ref, path: '/old' }))
  expect(listFileTree).toHaveBeenCalledTimes(1)
  expect(el.textContent).toContain('current.html')
})
