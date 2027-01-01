import { useState } from 'react'
import { cloudSize, type CloudFile, type DiskSpace } from '@shared/cloud-storage'
export function spaceDetail(s?: DiskSpace) {
  return s
    ? ' · 需要 ' +
        s.required +
        ' B · 可用 ' +
        cloudSize(s.available) +
        (s.shortfall ? ' · 还差 ' + s.shortfall + ' B' : '')
    : ''
}
export function DownloadFile({
  file,
  root,
  revision,
  local,
}: {
  file: CloudFile
  root: string
  revision: number
  local?: string
}) {
  const [editing, toggle] = useState(false)
  const [destination, setFolder] = useState('.')
  const [saveAs, rename] = useState(file.name)
  const [message, report] = useState('')
  const [busy, wait] = useState(false)
  const [requestId, reset] = useState(() => crypto.randomUUID())
  if (
    !file.version ||
    !file.size ||
    file.mimeType.startsWith('application/vnd.google-apps.') ||
    !file.capabilities?.canDownload
  )
    return <small>不可下载</small>
  async function pickFolder() {
    wait(true)
    report('')
    try {
      const picked = await window.cclinkStudio.dialog.showOpenDialog({
        title: '选择项目内的下载目录',
        selectDirectory: true,
        defaultPath: root,
      })
      const path = picked.filePaths[0]
      if (picked.canceled || !path) return
      if (path !== root && !path.startsWith(root + '/')) return report('请选择当前项目内的目录')
      setFolder(path === root ? '.' : path.slice(root.length + 1))
    } catch {
      report('无法打开目录选择器，可手动输入项目子目录')
    } finally {
      wait(false)
    }
  }
  async function submit() {
    report('')
    wait(true)
    try {
      const result = await window.cclinkStudio.cloudStorage.command({
        action: 'download',
        connectionId: 'default',
        workspacePath: root,
        revision,
        requestId,
        fileId: file.id,
        version: file.version!,
        destination,
        saveAs,
      })
      if (!result.ok) return report(result.safeMessage + spaceDetail(result.space))
      toggle(false)
      reset(crypto.randomUUID())
      report('')
    } catch {
      report('无法登记任务，请刷新后重试')
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <small title={local}>{local ? '项目已有 · 已核验' : '浏览占盘 0 B · 本机副本未核实'}</small>
      {editing ? (
        <form
          className="drive-row"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label>
            项目子目录
            <input
              disabled={busy}
              required
              value={destination}
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void pickFolder()}>
            选择目录
          </button>
          <label>
            另存为
            <input
              disabled={busy}
              required
              value={saveAs}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <small>保留 2 GB 空间，不覆盖已有文件</small>
          {message && <span role="alert">{message}</span>}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              toggle(false)
              report('')
            }}
          >
            取消
          </button>
          <button disabled={busy}>开始下载</button>
        </form>
      ) : (
        <button onClick={() => toggle(true)}>下载到项目</button>
      )}
    </>
  )
}
