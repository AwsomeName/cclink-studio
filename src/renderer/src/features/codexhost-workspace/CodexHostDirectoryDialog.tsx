import { useEffect, useRef, useState } from 'react'
import type { CodexHostDirectory } from '@shared/codexhost-workspace'

export function CodexHostDirectoryDialog({
  machineId,
  home,
  onSelect,
  onClose,
}: {
  machineId: string
  home: string
  onSelect: (path: string) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [path, setPath] = useState(home)
  const [directory, setDirectory] = useState<CodexHostDirectory | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    let active = true
    setDirectory(null)
    setError('')
    void window.cclinkStudio.codexHostWorkspace
      .directories({ machineId, path })
      .then((response) => {
        if (!active) return
        if (response.success) setDirectory(response.value)
        else setError(response.error.message)
      })
      .catch(() => {
        if (active) setError('目录读取失败')
      })
    return () => {
      active = false
    }
  }, [machineId, path])
  return (
    <dialog ref={dialog} onCancel={onClose} aria-label="浏览远端目录">
      <h3>浏览目录</h3>
      <p>{path}</p>
      {path !== home && (
        <button onClick={() => setPath(path.slice(0, path.lastIndexOf('/')) || '/')}>上一级</button>
      )}
      {error && <p role="alert">{error}</p>}
      {!directory && !error && <p>正在读取目录…</p>}
      <div className="workspace-open-recent" style={{ maxHeight: '50vh', overflow: 'auto' }}>
        {directory?.children.map((name) => (
          <button
            key={name}
            onClick={() => setPath(directory.path.replace(/\/$/u, '') + '/' + name)}
          >
            {name}
          </button>
        ))}
      </div>
      <button onClick={onClose}>取消</button>
      <button disabled={!directory} onClick={() => onSelect(path)}>
        打开此目录
      </button>
    </dialog>
  )
}
