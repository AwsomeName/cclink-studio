import { DownloadFile } from './DownloadFile'
import { useTransfers } from './cloud-storage-store'
import { TransferPanel } from './TransferPanel'
import { pickUpload } from './upload-command'
import { useEffect, useState, useRef } from 'react'
import {
  cloudSize,
  driveFolder,
  driveTypes,
  type DriveView,
  type CloudFile,
  type CloudResult,
  type BindInput,
  type QueryInput,
} from '@shared/cloud-storage'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useDriveStatus, refreshDrive } from './cloud-storage-store'
import { openDriveSettings } from './navigation'
import { ColabSnippet } from './ColabSnippet'
import './cloud-storage.css'

const scopes = { workspace: '当前项目', studio: '全部 Studio', drive: '我的云端硬盘' }
const types = {
  folder: '文件夹',
  video: '视频',
  weights: '权重',
  dataset: '数据集',
  archive: '归档',
  cad: 'CAD',
}
type Filter = Pick<Extract<QueryInput, { action: 'search' }>, 'type' | 'name'>
type Page = Extract<CloudResult, { ok: true }>
export function CloudStoragePage({ root, tab }: { root: string; tab: Tab }) {
  const status = useDriveStatus()
  useEffect(() => {
    void refreshDrive()
  }, [root])
  if (!status?.authorized)
    return (
      <main className="drive-page">
        <h2>Google Drive 云存储</h2>
        <p>{status?.reason ?? '连接后可浏览云端文件，按需加载元数据。'}</p>
        <button onClick={openDriveSettings}>设置 Google Drive</button>
        <button onClick={() => void refreshDrive()}>刷新</button>
      </main>
    )
  return (
    <Browser
      key={root + ':' + status.revision}
      root={root}
      tab={tab}
      revision={status.revision}
      binding={status.binding}
      rootName={status.rootName}
    />
  )
}
function Browser({
  root,
  tab,
  revision,
  binding,
  rootName,
}: {
  root: string
  tab: Tab
  revision: number
  binding?: string
  rootName: string
}) {
  const view = tab.driveView ?? { scope: 'workspace' }
  const latest = useDriveStatus()
  const contentRevision = latest?.contentRevision
  const [filter, apply] = useState<Filter>({})
  const [draft, edit] = useState<Filter>({})
  const [reload, refresh] = useState(0)
  const [page, display] = useState<Page>()
  const [busy, wait] = useState(false)
  const [message, report] = useState('')
  const [candidates, choose] = useState<CloudFile[]>([])
  const [colab, setColab] = useState<{ path?: string; error?: string }>({})
  const [creating, form] = useState(false)
  const [name, rename] = useState(root.split('/').at(-1) ?? '')
  const [rootId, selectRoot] = useState<string>()
  const request = useRef(0)
  const searching = !!(filter.name || filter.type)
  const current = page?.trail?.at(-1)
  function open(next: DriveView) {
    apply({})
    edit({})
    display(undefined)
    report('')
    choose([])
    useTabStore.getState().setDriveView(tab.id, next)
    refresh((n) => n + 1)
  }
  function accept(result: CloudResult) {
    if (!result.ok) {
      report(result.safeMessage)
      choose(result.code === 'ambiguous' ? (result.candidates ?? []) : [])
      return false
    }
    return result.status.revision === revision
  }
  async function load(cursor?: string, background = false) {
    const order = ++request.current
    wait(true)
    report('')
    choose([])
    if (!cursor) {
      confirmTrash(undefined)
      if (!background) display(undefined)
    }
    try {
      const result = await window.cclinkStudio.cloudStorage.query(
        searching
          ? { action: 'search', ...view, ...filter, cursor }
          : { action: 'list', ...view, cursor },
      )
      if (request.current !== order || !accept(result) || !result.ok) return
      display((prev) => ({
        ...result,
        files: [...(cursor ? (prev?.files ?? []) : []), ...(result.files ?? [])],
      }))
    } catch {
      if (order === request.current) report('读取失败，请刷新')
    } finally {
      if (order === request.current) wait(false)
    }
  }
  const loaded = useRef<{ binding?: string; contentRevision?: number }>(undefined)
  useEffect(() => {
    const before = loaded.current
    loaded.current = { binding, contentRevision }
    if (before && before.binding !== binding && view.scope === 'workspace' && view.folderId) {
      open({ scope: 'workspace' })
      return
    }
    void load(
      undefined,
      !!before && before.binding === binding && before.contentRevision !== contentRevision,
    )
    return () => {
      request.current++
    }
  }, [view.scope, view.folderId, filter, reload, binding, contentRevision])
  useEffect(() => {
    let active = true
    setColab({})
    if (binding && view.scope === 'workspace')
      void window.cclinkStudio.cloudStorage
        .query({ action: 'colabPath', folderId: binding })
        .then((r) => {
          if (!active) return
          if (!r.ok) setColab({ error: r.safeMessage })
          else if (r.status.revision === revision) setColab({ path: r.colabPath })
        })
        .catch(() => {
          if (active) setColab({ error: 'Colab 路径核验失败' })
        })
    return () => {
      active = false
    }
  }, [binding, revision, reload, contentRevision, view.scope])
  async function bind(fields: Pick<BindInput, 'folderId' | 'create' | 'unbind' | 'rootId'>) {
    wait(true)
    report('')
    try {
      const result = await window.cclinkStudio.cloudStorage.command({
        action: 'bind',
        requestId: crypto.randomUUID(),
        connectionId: 'default',
        workspacePath: root,
        revision,
        ...fields,
      })
      if (!accept(result)) return
      form(false)
      selectRoot(undefined)
      await refreshDrive()
      open({ scope: fields.unbind ? 'drive' : 'workspace' })
    } catch {
      report('绑定失败，请检查当前工作空间并刷新')
    } finally {
      wait(false)
    }
  }
  const [trashId, confirmTrash] = useState<string>()
  async function trash(file: CloudFile) {
    wait(true)
    try {
      const r = await window.cclinkStudio.cloudStorage.command({
        action: 'trash',
        connectionId: 'default',
        workspacePath: root,
        revision,
        fileId: file.id,
        version: file.version!,
      })
      if (accept(r)) {
        display(
          (before) => before && { ...before, files: before.files?.filter((f) => f.id !== file.id) },
        )
        await refreshDrive()
      }
    } catch {
      report('云端回收结果待核实，请刷新')
    } finally {
      wait(false)
      confirmTrash(undefined)
    }
  }
  const receipts = useTransfers()
  const status = latest ?? page?.status
  return (
    <main className="drive-page">
      <header className="drive-row">
        <div>
          <h2>Google Drive 云存储</h2>
          <small>{status?.email ?? '按需加载元数据'} · 浏览仅列元数据，文件正文占盘 0 B</small>
        </div>
        <button onClick={() => pickUpload(root)}>↑ 上传本地文件</button>
        <button onClick={openDriveSettings}>连接设置</button>
        <button
          disabled={busy}
          onClick={() => {
            void refreshDrive()
            refresh((n) => n + 1)
          }}
        >
          刷新
        </button>
      </header>
      {latest?.reason && <p role="alert">{latest.reason}</p>}
      <TransferPanel root={root} />
      <nav className="drive-row" aria-label="浏览范围">
        {(Object.keys(scopes) as DriveView['scope'][]).map((scope) => (
          <button key={scope} aria-pressed={scope === view.scope} onClick={() => open({ scope })}>
            {scopes[scope]}
          </button>
        ))}
      </nav>
      {status && (
        <div className="drive-stats">
          <div>
            Google One 已用 / 总容量
            <strong>
              {cloudSize(status.usage)} / {cloudSize(status.limit)}
            </strong>
            {status.limit && status.usage && Number(status.limit) > 0 && (
              <progress max={Number(status.limit)} value={Number(status.usage)} />
            )}
          </div>
          <div>
            本机项目卷可用<strong>{cloudSize(status.available ?? page?.status.available)}</strong>
          </div>
          <div>
            本机近 24 h 上传估算<strong>{cloudSize(latest?.uploaded24h)} / 750 GB 参考线</strong>
            <small>{latest?.quotaPaused ? '上传已暂停' : '按小时统计，非账号剩余额度'}</small>
          </div>
          <div>
            当前项目绑定<strong>{status.binding ?? '未绑定'}</strong>
          </div>
        </div>
      )}
      <div className="drive-row">
        {!binding && view.scope === 'workspace' && (
          <>
            <button disabled={busy} onClick={() => open({ scope: 'drive' })}>
              选择已有目录
            </button>
            <button
              disabled={busy}
              onClick={() => void bind({ create: root.split('/').at(-1), rootId })}
            >
              创建并绑定 {rootName}/{root.split('/').at(-1)}
            </button>
          </>
        )}
        {current && current.parents?.length && current.id !== binding ? (
          <button disabled={busy} onClick={() => void bind({ folderId: current.id, rootId })}>
            绑定当前目录
          </button>
        ) : null}
        <button disabled={busy} onClick={() => form(!creating)}>
          新建项目目录
        </button>
        {binding && (
          <button disabled={busy} onClick={() => void bind({ unbind: true })}>
            解除绑定
          </button>
        )}
      </div>
      {creating && (
        <div className="drive-row">
          <span>MyDrive / {rootId ?? rootName} /</span>
          <input
            aria-label="项目目录名称"
            value={name}
            onChange={(e) => rename(e.target.value)}
            maxLength={128}
          />
          <button
            disabled={busy || !name.trim()}
            onClick={() => void bind({ create: name, rootId })}
          >
            创建并绑定（缺少根目录时一并创建）
          </button>
        </div>
      )}
      {view.scope === 'workspace' && colab.path && (
        <ColabSnippet key={colab.path} path={colab.path} />
      )}
      {colab.error && (
        <p>
          {colab.error} · {binding}
        </p>
      )}
      <div className="drive-row">
        {page?.trail?.map((f, i) => (
          <button
            key={f.id}
            title={f.id}
            onClick={() => open({ scope: view.scope, folderId: i ? f.id : undefined })}
          >
            {i ? ' / ' + f.name : view.scope === 'drive' ? 'MyDrive' : f.name}
          </button>
        ))}
      </div>
      <form
        className="drive-row"
        onSubmit={(e) => {
          e.preventDefault()
          apply({ ...draft })
        }}
      >
        <input
          placeholder="搜索当前目录和子目录…"
          aria-label="文件或目录名称"
          maxLength={256}
          value={draft.name ?? ''}
          onChange={(e) => edit({ ...draft, name: e.target.value })}
        />
        <select
          aria-label="文件类型"
          value={draft.type ?? ''}
          onChange={(e) => {
            const next = { ...draft, type: driveTypes.find((t) => t === e.target.value) }
            edit(next)
            apply(next)
          }}
        >
          <option value="">全部类型</option>
          {driveTypes.map((t) => (
            <option key={t} value={t}>
              {types[t]}
            </option>
          ))}
        </select>
        <button>搜索</button>
        <button type="button" onClick={() => open(view)}>
          清除
        </button>
      </form>
      {message && <p role="alert">{message}</p>}
      {candidates.map((file) => (
        <div className="drive-row" key={file.id}>
          <code>
            {file.name} · {file.id}
          </code>
          {file.name === rootName && !rootId ? (
            <button
              onClick={() => {
                selectRoot(file.id)
                open({ scope: 'drive', folderId: file.id })
                form(true)
              }}
            >
              浏览并选为 Studio 根目录
            </button>
          ) : (
            <button onClick={() => void bind({ folderId: file.id, rootId })}>按 ID 绑定</button>
          )}
        </div>
      ))}
      {page && (
        <>
          <table>
            <thead>
              <tr>
                <th>名称与 ID</th>
                <th>大小</th>
                <th>来源 / 更新</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {page.files?.map((file) => (
                <tr key={file.id}>
                  <td>
                    {file.mimeType === driveFolder ? (
                      <button onClick={() => open({ scope: view.scope, folderId: file.id })}>
                        ▸ {file.name}
                      </button>
                    ) : (
                      file.name
                    )}
                    <small>{file.id}</small>
                    {searching && file.parents?.length === 1 && file.parents[0] !== current?.id && (
                      <button
                        title={file.parents[0]}
                        onClick={() => open({ scope: view.scope, folderId: file.parents![0] })}
                      >
                        打开所在目录
                      </button>
                    )}
                    {file.mimeType !== driveFolder && (
                      <small>
                        {file.sha256Checksum
                          ? 'SHA-256 ' + file.sha256Checksum
                          : file.md5Checksum
                            ? 'MD5 ' + file.md5Checksum
                            : '无摘要'}
                      </small>
                    )}
                  </td>
                  <td>{file.mimeType === driveFolder ? '—' : cloudSize(file.size)}</td>
                  <td>
                    Google Drive
                    <small>
                      {file.modifiedTime ? new Date(file.modifiedTime).toLocaleString() : '未知'}
                    </small>
                  </td>
                  <td>
                    {file.mimeType !== driveFolder && (
                      <>
                        {file.version &&
                          file.capabilities?.canTrash &&
                          (trashId === file.id ? (
                            <>
                              <button disabled={busy} onClick={() => void trash(file)}>
                                确认移入云端回收站
                              </button>
                              <button onClick={() => confirmTrash(undefined)}>取消</button>
                            </>
                          ) : (
                            <button disabled={busy} onClick={() => confirmTrash(file.id)}>
                              移入云端回收站
                            </button>
                          ))}
                        <DownloadFile
                          key={file.version}
                          file={file}
                          root={root}
                          revision={revision}
                          local={
                            receipts.find(
                              (t) =>
                                t.fileId === file.id &&
                                t.root === root &&
                                t.version === file.version &&
                                t.verified &&
                                t.localVerified,
                            )?.localPath
                          }
                        />
                      </>
                    )}
                    {file.mimeType === driveFolder && file.id !== binding && (
                      <button
                        disabled={busy}
                        onClick={() => void bind({ folderId: file.id, rootId })}
                      >
                        绑定项目
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!page.files?.length && !page.incomplete && !page.cursor && (
            <p>{searching ? '未找到匹配项' : '目录为空'}</p>
          )}
          {(page.incomplete || page.cursor) && (
            <p>仅显示部分结果{page.incomplete ? '，请刷新或缩小范围' : ''}</p>
          )}
          {page.cursor && (
            <button disabled={busy} onClick={() => void load(page.cursor)}>
              继续加载
            </button>
          )}
        </>
      )}
      {busy && <p role="status">正在核验云端数据…</p>}
    </main>
  )
}
