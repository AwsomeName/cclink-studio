import { useEffect, useState } from 'react'
import type { FsDirEntry } from '@shared/ipc/fs'
import { useTabStore, useWorkspaceStore } from '../../../stores'
import { useToastStore } from '../../../components/common/Toast'
import { openWorkTaskTab, showWorkTaskConversation } from '../../task-tabs/task-actions'

export async function startStepDesign(path: string) {
  const root = useWorkspaceStore.getState().activeWorkspaceRef
  if (root.kind !== 'local') throw Error('请先选择本地项目')
  const result = await window.cclinkStudio.cad.designStep({ kind: 'import', path })
  if (!result.success) throw Error(result.error)
  if (result.data.kind !== 'import') throw Error('未能创建设计')
  const current = useWorkspaceStore.getState().activeWorkspaceRef
  if (current.kind !== 'local' || current.path !== root.path) return
  const { path: task, title } = result.data
  openWorkTaskTab(task, title)
  await showWorkTaskConversation(task, title, { create: true })
}

export function StepEntry({ path }: { path: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      className="active"
      disabled={busy}
      title="原件保留，在独立副本上设计和试装"
      onClick={async () => {
        setBusy(true)
        try {
          await startStepDesign(path)
        } catch (e) {
          useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
        } finally {
          setBusy(false)
        }
      }}
    >
      {busy ? '准备副本…' : '结构设计 · 修改副本'}
    </button>
  )
}

export function StepPicker({
  root,
  onSelect,
  purpose,
}: {
  purpose?: 'frame'
  root: string
  onSelect?: (path: string) => void
}) {
  const [folder, setFolder] = useState(root)
  const [files, setFiles] = useState<FsDirEntry[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError('')
    setFiles([])
    void window.cclinkStudio.fs
      .readDir(folder)
      .then((entries) => {
        if (!cancelled)
          setFiles(
            entries.filter(
              (e) =>
                !e.symbolicLink &&
                !e.name.startsWith('.') &&
                (e.type === 'directory' || /\.ste?p$/i.test(e.name)),
            ),
          )
      })
      .catch((e) => {
        if (!cancelled) setError(String(e))
      })
    return () => {
      cancelled = true
    }
  }, [folder, open])
  return (
    <div className="step-picker">
      <button type="button" className="sidebar-primary-button" onClick={() => setOpen(!open)}>
        {purpose === 'frame' ? '选择镜框 STEP' : onSelect ? '选择盖板 STEP' : '打开 STEP'}
        {open ? ' ▴' : ' ▾'}
      </button>
      {open && (
        <>
          <small>
            {purpose === 'frame'
              ? '选已处于展开位置的镜框单件'
              : onSelect
                ? '选已处于合盖位置的同坐标单件'
                : '选文件预览，再点「结构设计 · 修改副本」'}
          </small>
          {folder !== root && (
            <button onClick={() => setFolder(folder.slice(0, folder.lastIndexOf('/')))}>
              ‹ 上级 · {folder.split('/').pop()}
            </button>
          )}
          {error ||
            files.map((e) => (
              <button
                key={e.path}
                title={e.name}
                onClick={() => {
                  if (e.type === 'directory') return setFolder(e.path)
                  if (onSelect) {
                    setOpen(false)
                    onSelect(e.path.slice(root.replace(/\/+$/, '').length + 1))
                    return
                  }
                  useTabStore.getState().openTab({
                    type: 'model',
                    filePath: e.path,
                    title: e.name,
                    icon: '◇',
                    workspaceRef: { kind: 'local', path: root },
                  })
                }}
              >
                {e.type === 'directory' ? '› ' : '◇ '}
                {e.name}
              </button>
            ))}
          {!error && !files.length && <small>此目录没有 STEP 文件</small>}
        </>
      )}
    </div>
  )
}
