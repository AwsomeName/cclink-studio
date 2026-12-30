import { useEffect, useState } from 'react'
import type { ProductNode, ProductSnapshot } from '@shared/app-development'
import { fileTreeMenuEvents, openFileTreeNode } from '../../components/sidebar/FileTree'
import { useFsStore, type FileTreeNode } from '../../stores/fs-store'
import { findFileTreeNode } from '../../utils/workspace-tree'
import { currentLocalRoot, useActiveLocalRoot } from '../workspace-open/project-tools'

// Only the feature's own material. Do not descend into nested features or build artifacts.
const featureFolders = new Map<string, RegExp | null>([
  ['screens', /\.ya?ml$/i],
  ['scenes', /\.ya?ml$/i],
  ['mockups', /\.html$/i],
  ['mockups/b', /\.html$/i],
  ['rounds', /\.ya?ml$/i],
  ['cases', /^index\.yaml$/],
  ['runs', null],
  ['runs/1-define', /^(review|redraw)\.json$/],
  ['runs/2-develop', /^screens\.json$/],
  ['runs/3-cases', /^authoring\.json$/],
  ['runs/4-iterate', /^(screens|station)\.json$/],
])

// File commands validate membership in this same tree. Populate it without changing
// the user's selection or expanded directories in the Files panel.
async function loadFiles(
  root: string,
  directory: string,
  feature: boolean,
  current: () => boolean,
) {
  const files: FileTreeNode[] = []
  const lookup = (path: string) => findFileTreeNode(useFsStore.getState().tree, path)
  const read = async (path: string) => {
    if (!current() || !(await useFsStore.getState().refreshDir(path)) || !current()) return
    return path === root ? useFsStore.getState().tree : lookup(path)?.children
  }
  let path = root
  for (const part of directory.split('/')) {
    const child = path + '/' + part
    if (!lookup(child) && !(await read(path))) return
    const entry = lookup(child)
    if (!entry || entry.type !== 'directory' || entry.symbolicLink) return
    path = child
  }
  const entries = await read(path)
  if (!entries) return
  const manifest = directory === 'product' ? 'product.yaml' : 'node.yaml'
  files.push(...entries.filter((f) => f.name === manifest && f.type === 'file' && !f.symbolicLink))
  if (feature) {
    const folders = new Map([['', entries]])
    for (const [folder, pattern] of featureFolders) {
      const parts = folder.split('/')
      const name = parts.pop()
      const sub = folders.get(parts.join('/'))?.find((entry) => entry.name === name)
      if (sub?.type !== 'directory' || sub.symbolicLink) continue
      const children = await read(sub.path)
      if (!children) return
      folders.set(folder, children)
      if (pattern)
        files.push(
          ...children.filter((f) => f.type === 'file' && !f.symbolicLink && pattern.test(f.name)),
        )
    }
  }
  return files
}

export function ProductNodeFiles({
  owner,
  snapshot,
}: {
  owner?: ProductNode
  snapshot: ProductSnapshot | null
}) {
  const root = useActiveLocalRoot()
  const directory = owner?.path ?? 'product'
  const feature = owner?.kind === 'feature'
  const [expanded, setExpanded] = useState(false)
  const [result, setResult] = useState<{
    root: string
    directory: string
    snapshot: ProductSnapshot
    files?: FileTreeNode[]
  }>()
  const available = root && snapshot && snapshot.status !== 'error'
  useEffect(() => {
    if (!available) return
    let disposed = false
    const current = () => !disposed && currentLocalRoot() === root
    void loadFiles(root, directory, feature, current).then((files) => {
      if (current()) setResult({ root, directory, snapshot, files })
    })
    return () => {
      disposed = true
    }
  }, [root, directory, feature, snapshot, available])
  const loaded =
    available &&
    result?.root === root &&
    result.directory === directory &&
    result.snapshot === snapshot
  const files = loaded ? result.files : undefined
  return (
    <div className="appdev-node-files">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        本节点文件 ({files?.length ?? 0})
      </button>
      {expanded && (
        <div className="appdev-file-list">
          {!files?.length && (
            <span role="status">
              {!available
                ? '暂无可用目录'
                : !loaded
                  ? '正在读取文件…'
                  : files
                    ? '暂无关联文件'
                    : '文件读取失败，请刷新目录'}
            </span>
          )}
          {files?.map((file) => (
            <button
              key={file.path}
              type="button"
              title={file.path}
              onClick={() => void openFileTreeNode(file, root)}
              {...fileTreeMenuEvents(file, root)}
            >
              <span>{file.path.slice(`${root}/${directory}/`.length)}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
