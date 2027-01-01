import { useEffect, useState } from 'react'
import type { FsDirEntry } from '@shared/ipc/fs'
import { useTabStore, useWorkspaceStore } from '../../../stores'
import { useToastStore } from '../../../components/common/Toast'
import { openDesign } from './design-navigation'

export async function startStepDesign(path: string) {
  const root = useWorkspaceStore.getState().activeWorkspaceRef
  if (root.kind !== 'local') throw Error('请先选择本地项目')
  const result = await window.cclinkStudio.cad.designStep({ kind: 'import', path })
  if (!result.success) throw Error(result.error)
  if (result.data.kind !== 'import') throw Error('未能创建设计')
  const current = useWorkspaceStore.getState().activeWorkspaceRef
  if (current.kind !== 'local' || current.path !== root.path) return
  openDesign(root.path, result.data.path, undefined, result.data.title)
}

export async function openPartDirectory(root: string, path: string) {
  const existing = await window.cclinkStudio.fs.stat(path + '/design.json').catch(() => null)
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind !== 'local' || active.path !== root) return
  if (existing) openDesign(root, path)
  else await startStepDesign(path + '/model.step')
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
  purpose?: 'part' | 'frame' | 'source'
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
                (e.type === 'directory' ||
                  (purpose === 'part' ? e.name === 'model.step' : /\.ste?p$/i.test(e.name))),
            ),
          )
      })
      .catch((e) => {
        if (!cancelled) setError(String(e))
      })
    return () => {
      cancelled = true
    }
  }, [folder, open, purpose])
  return (
    <div className="step-picker">
      <button type="button" className="sidebar-primary-button" onClick={() => setOpen(!open)}>
        {purpose === 'part'
          ? '使用已有零件目录（高级）'
          : purpose === 'source'
            ? '重新指定原件'
            : purpose === 'frame'
              ? '选择镜框 STEP'
              : onSelect
                ? '选择盖板 STEP'
                : '打开 STEP'}
        {open ? ' ▴' : ' ▾'}
      </button>
      {open && (
        <>
          <small>
            {purpose === 'part'
              ? '选择目录内的 model.step，打开已有设计或创建独立副本'
              : purpose === 'source'
                ? '选择移动后的同一原件，哈希必须一致'
                : purpose === 'frame'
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
                  if (purpose === 'part') {
                    void openPartDirectory(root, folder)
                      .then(() => setOpen(false))
                      .catch((e) => setError(String(e)))
                    return
                  }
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
