import React, { useEffect, useRef, useState } from 'react'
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
}): React.ReactElement {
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
    <dialog ref={dialog} className="chs-dir-dialog" onCancel={onClose} aria-label="浏览远端目录">
      <div className="chs-dir-head">
        <h3>浏览目录</h3>
        <p title={path}>{path}</p>
      </div>
      <div className="chs-dir-body">
        {path !== home && (
          <button
            type="button"
            className="chs-dir-up"
            onClick={() => setPath(path.slice(0, path.lastIndexOf('/')) || '/')}
          >
            ← 上一级
          </button>
        )}
        {error && (
          <p role="alert" className="workspace-open-error">
            {error}
          </p>
        )}
        {!directory && !error && <p className="chs-dir-note">正在读取目录…</p>}
        {directory && !directory.children.length && (
          <p className="chs-dir-note">这里没有子文件夹，可以直接打开此目录。</p>
        )}
        <div className="workspace-open-recent chs-dir-list">
          {directory?.children.map((name) => (
            <button
              type="button"
              key={name}
              onClick={() => setPath(directory.path.replace(/\/$/u, '') + '/' + name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="chs-dir-actions">
        <span>只显示文件夹</span>
        <button type="button" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="chs-dir-primary"
          disabled={!directory}
          onClick={() => onSelect(path)}
        >
          打开此目录
        </button>
      </div>
    </dialog>
  )
}
