import { useEffect } from 'react'
import { create } from 'zustand'
import { cloudSize, busyTransfer } from '@shared/cloud-storage'
import { useFsStore } from '../../stores/fs-store'
import type { FileTreeNode } from '../../utils/workspace-tree'
import { refreshDrive, useDriveStatus, useTransfers } from './cloud-storage-store'
const useFootprint = create<{
  available?: string
  capacity?: string
  revision?: number
  change: number
  root?: string
  verified: string[]
  label?: string
}>(() => ({ verified: [], change: 0 }))
export const invalidateFootprint = () => {
  if (useFootprint.getState().verified.length) void refreshDrive()
  useFootprint.setState((s) => ({ change: s.change + 1, verified: [] }))
}
export function DriveMark({ node }: { node: FileTreeNode }) {
  const latest = useTransfers().find(
    (t) => t.localPath === node.path && (busyTransfer(t) || t.verified),
  )
  const verified = useFootprint((s) => s.verified.includes(node.path))
  if (!latest) return null
  if (busyTransfer(latest)) return <small title="云盘传输中">☁…</small>
  return latest.verified && latest.localVerified && verified ? (
    <small title={'云端核验回执 · ' + latest.fileId}>☁✓</small>
  ) : null
}
export function DriveFootprint({ root }: { root: string }) {
  const status = useDriveStatus()
  const tree = useFsStore((s) => (s.workspacePath === root ? s.tree : undefined))
  const last = useTransfers()
    .filter((t) => t.verified)
    .map((t) => t.taskId + ':' + t.localTrash)
    .join()
  const change = useFootprint((s) => s.change)
  const { available, capacity } = useFootprint()
  const label = useFootprint((s) =>
    s.root === root && s.revision === status?.revision ? s.label : undefined,
  )
  const revision = status?.revision,
    authorized = status?.authorized
  useEffect(() => {
    if (!tree || !authorized || revision === undefined) return
    let active = true
    const paths: string[] = []
    function visit(entries: FileTreeNode[]) {
      for (const n of entries) {
        if (n.type === 'directory') {
          if (n.children) visit(n.children)
        } else if (!n.symbolicLink) paths.push(n.path)
      }
    }
    visit(tree)
    const timer = setTimeout(() => {
      void window.cclinkStudio.cloudStorage
        .command({
          action: 'footprint',
          paths: paths.slice(0, 256),
          connectionId: 'default',
          workspacePath: root,
          revision,
        })
        .then((r) => {
          if (!active || !r.ok || !r.footprint) return
          const { count, bytes, verified, available, capacity } = r.footprint
          useFootprint.setState({
            root,
            revision,
            available,
            capacity,
            verified,
            label:
              '已统计 ' +
              count +
              '/' +
              paths.length +
              ' 项 · 待归档约 ' +
              (count ? cloudSize(bytes) : '未知'),
          })
        })
        .catch(() => {})
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [tree, root, last, revision, authorized, change])
  return authorized && label ? (
    <span
      className="drive-footprint"
      title="仅统计文件树已枚举的前 256 项普通文件，按最近核验回执估算，不含未展开目录"
    >
      {label}
      {capacity && available && Number(capacity) > 0 && (
        <>
          <progress
            aria-label="项目卷已用空间"
            max={Number(capacity)}
            value={Number(capacity) - Number(available)}
          />
          可用 {cloudSize(available)} / {cloudSize(capacity)}
        </>
      )}
    </span>
  ) : null
}
