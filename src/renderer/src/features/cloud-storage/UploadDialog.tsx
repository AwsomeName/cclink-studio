import { useEffect, useRef, useState } from 'react'
import { cloudSize, driveFolder, type CloudFile, type CloudResult } from '@shared/cloud-storage'
import { isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useUpload } from './upload-command'
import { openDrive } from './navigation'
import './cloud-storage.css'

const close = () => useUpload.setState({ selection: undefined })
export function UploadDialog() {
  const selection = useUpload((s) => s.selection)
  return selection ? <Upload key={selection.filePath} {...selection} /> : null
}
function Upload({
  moveToTrash: initialTrash,
  target,
  filePath,
  root,
  source,
  status,
}: NonNullable<ReturnType<typeof useUpload.getState>['selection']>) {
  const [folderMode, setFolderMode] = useState<'archive' | 'tree'>(
    source.archiveAvailable ? 'archive' : 'tree',
  )
  const [moveToTrash, setTrash] = useState(initialTrash)
  const ref = useRef<HTMLDialogElement>(null)
  const [policy, choose] = useState<'update' | 'copy' | 'skip'>('update')
  const [scope, selectScope] = useState<'default' | 'workspace' | 'drive'>(
    status.binding ? 'default' : 'drive',
  )
  const custom = scope !== 'default'
  const [page, display] = useState<Extract<CloudResult, { ok: true }>>()
  const [error, report] = useState('')
  const [busy, wait] = useState(false)
  const [submitting, submit] = useState(false)
  const [requestId] = useState(() => crypto.randomUUID())
  const order = useRef(0)
  const listed = useRef<string | undefined>(undefined)
  const folder = page?.trail?.at(-1)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function browse(folderId?: string, cursor?: string) {
    const token = ++order.current
    wait(true)
    report('')
    if (!cursor) display(undefined)
    try {
      const r = await window.cclinkStudio.cloudStorage.query({
        action: 'list',
        surface: 'upload',
        scope: scope === 'workspace' ? 'workspace' : 'drive',
        folderId,
        cursor,
      })
      if (token !== order.current) return
      if (!r.ok) return report(r.safeMessage)
      if (r.status.revision !== status.revision) return report('账号已变化，请重新选择')
      if (scope === 'workspace' && r.status.binding !== status.binding)
        return report('项目绑定已变化，请重新选择')
      listed.current = folderId
      display((prev) => ({
        ...r,
        files: [...(cursor ? (prev?.files ?? []) : []), ...(r.files ?? [])],
      }))
    } catch {
      if (token === order.current) report('加载失败，请重试')
    } finally {
      if (token === order.current) wait(false)
    }
  }
  useEffect(() => {
    if (custom) void browse()
    return () => {
      order.current++
    }
  }, [scope])
  function switchScope(next: typeof scope) {
    if (scope === next) return
    display(undefined)
    report('')
    selectScope(next)
  }
  async function upload() {
    if (!isWorkspaceTargetCurrent(target)) return report('项目已切换，请重新选择')
    wait(true)
    submit(true)
    try {
      const r = await window.cclinkStudio.cloudStorage.command({
        action: 'upload',
        moveToTrash,
        ...(source.directory ? { folderMode } : {}),
        filePath,
        policy,
        requestId,
        sourceStamp: source.stamp,
        folderId: custom ? folder?.id : undefined,
        expectedBinding: custom ? undefined : status.binding,
        connectionId: 'default',
        revision: status.revision,
        workspacePath: root,
      })
      if (!r.ok)
        return report(
          [r.safeMessage, ...(r.candidates ?? []).map((f) => f.name + ' · ' + f.id)].join(' '),
        )
      close()
      if (isWorkspaceTargetCurrent(target)) openDrive(root)
    } catch {
      report('上传请求失败，请检查工作空间')
    } finally {
      submit(false)
      wait(false)
    }
  }
  const item = (f: CloudFile) => (
    <button key={f.id} title={f.id} disabled={busy} onClick={() => void browse(f.id)}>
      ▸ {f.name}
    </button>
  )
  return (
    <dialog
      ref={ref}
      className="drive-page drive-dialog"
      onCancel={(event) => (submitting ? event.preventDefault() : close())}
    >
      <h2>上传到 Google Drive</h2>
      <p>
        {filePath}
        <small>
          {cloudSize(source.size)} · {source.size} 字节 · 校验完整 MD5
        </small>
      </p>
      <fieldset disabled={submitting}>
        {source.directory && (
          <>
            <label className="drive-row">
              目录上传方式
              <select
                aria-label="目录上传方式"
                value={folderMode}
                onChange={(e) => setFolderMode(e.target.value as typeof folderMode)}
              >
                <option value="archive" disabled={!source.archiveAvailable}>
                  打包为 .tar.zst（推荐）
                </option>
                <option value="tree">保持原目录</option>
              </select>
            </label>
            <small>
              {!source.archiveAvailable
                ? '当前运行时缺少 Zstd，打包不可用。'
                : folderMode === 'archive'
                  ? '需要本机暂存空间，包内含 SHA-256 清单。'
                  : '逐项上传，可单独下载。'}
              包含隐藏项与空目录，任一项未核验都会保留整个目录。
            </small>
          </>
        )}
        <p>目标账号 · {page?.status.email ?? status.email ?? status.alias}</p>
        <div className="drive-row">
          {status.binding && (
            <>
              <button disabled={busy} aria-pressed={!custom} onClick={() => switchScope('default')}>
                项目 / exports
              </button>
              <button
                disabled={busy}
                aria-pressed={scope === 'workspace'}
                onClick={() => switchScope('workspace')}
              >
                选择项目子目录
              </button>
            </>
          )}
          <button
            disabled={busy}
            aria-pressed={scope === 'drive'}
            onClick={() => switchScope('drive')}
          >
            选择云盘目录（全盘）
          </button>
        </div>
        {!custom && <small>默认上传到已绑定项目的 exports 子目录，缺少时自动创建。</small>}
        {custom && (
          <section className="drive-colab">
            <div className="drive-row">{page?.trail?.map(item)}</div>
            {busy && !submitting && <small>正在读取目录…</small>}
            {!page && !busy && <button onClick={() => void browse()}>重新读取</button>}
            {page?.incomplete && <small>仅显示部分目录，请刷新重试。</small>}
            <div className="drive-row">
              {page?.files?.filter((f) => f.mimeType === driveFolder).map(item)}
              {page?.cursor && (
                <button disabled={busy} onClick={() => void browse(listed.current, page.cursor)}>
                  加载更多目录
                </button>
              )}
            </div>
            当前目录 · {folder?.name} <small>{folder?.id}</small>
          </section>
        )}
        <label className="drive-row">
          同名文件
          <select value={policy} onChange={(e) => choose(e.target.value as typeof policy)}>
            <option value="update">更新同一 fileId，保留原链接</option>
            <option value="copy">加时间戳另存</option>
            <option value="skip">跳过</option>
          </select>
        </label>
        <label className="drive-row">
          <input
            type="checkbox"
            checked={moveToTrash}
            onChange={(e) => setTrash(e.target.checked)}
          />
          核对 MD5 后移入本机废纸篓
        </label>
        <small>
          {moveToTrash
            ? '仅当完整 MD5 一致、原件未改且未取消时移动。断网、跳过或校验失败均保留原件。可从系统废纸篓恢复，仍可能占用空间。'
            : '保留本机原件'}
        </small>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer className="drive-row">
        <button disabled={submitting} onClick={close}>
          取消
        </button>
        <button
          aria-pressed="true"
          disabled={busy || (custom && !folder)}
          onClick={() => void upload()}
        >
          开始上传
        </button>
      </footer>
    </dialog>
  )
}
