import { useEffect, useRef, useState } from 'react'
import type { FsDirEntry } from '@shared/ipc/fs'
import type { HistoryListItemDto } from '@shared/ipc/history'
import { HISTORY_STATUS_LABEL } from '@shared/history/history-file'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { conversationBusyStatus } from '../agent-conversations/conversation-state'
import { openProjectDocument } from '../task-tabs/task-actions'
import {
  reconcileManuscriptDestination,
  hideManuscript,
  isManuscript,
  useDocuments,
  type Manuscript,
} from './documents'
import { openWriting, writingError } from './open-writing'
import './writing.css'

function FilePicker({
  root,
  mode,
  close,
}: {
  root: string
  mode: 'new' | 'open' | Manuscript
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [dir, setDir] = useState(root)
  const [name, setName] = useState('')
  const [files, setFiles] = useState<FsDirEntry[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const create = mode === 'new'
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    let active = true
    setFiles([])
    setError('')
    void window.cclinkStudio.fs
      .readDir(dir)
      .then((entries) => {
        if (active)
          setFiles(
            entries.filter(
              (e) =>
                !e.symbolicLink &&
                !e.name.startsWith('.') &&
                (e.type === 'directory' || (!create && isManuscript(e.path))),
            ),
          )
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
    return () => {
      active = false
    }
  }, [dir, create])
  async function pick(path: string) {
    if (busy) return
    setBusy(true)
    try {
      if (create) {
        if (!name.trim() || /[\\/\0]/.test(name) || !isManuscript(path))
          throw Error('请输入有效文稿名')
        const owner = getWorkspaceStateOwnerKey()
        await window.cclinkStudio.fs.createFile(path)
        if (getWorkspaceStateOwnerKey() !== owner) return
        reconcileManuscriptDestination(root, path)
      }
      await openWriting(root, path, { replace: typeof mode === 'object' ? mode.id : undefined })
      close()
    } catch (e) {
      setError(String(e))
      setBusy(false)
    }
  }
  return (
    <dialog className="writing-picker" ref={dialog} onCancel={close}>
      <h3>
        {create ? '新建文稿' : mode === 'open' ? '打开项目里已有的 Markdown' : '重新指定文件'}
      </h3>
      {typeof mode === 'object' && (
        <p>已找不到 {mode.path.slice(root.length + 1)}，选择新位置后继续原会话。</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (create)
            void pick(
              dir + '/' + name.trim() + (/\.(md|markdown)$/i.test(name.trim()) ? '' : '.md'),
            )
        }}
      >
        {create && (
          <input
            autoFocus
            aria-label="文稿名"
            placeholder="文稿名.md"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
        <p>
          <button
            type="button"
            disabled={dir === root}
            onClick={() => setDir(dir.slice(0, dir.lastIndexOf('/')))}
          >
            ↑ 上一级
          </button>{' '}
          {dir.slice(root.length + 1) || '根目录'}
        </p>
        <div className="writing-files">
          {files.map((e) => (
            <button
              type="button"
              key={e.path}
              disabled={busy}
              onClick={() => (e.type === 'directory' ? setDir(e.path) : void pick(e.path))}
            >
              {e.type === 'directory' ? '▸ ' : ''}
              {e.name}
            </button>
          ))}
          {!files.length && (
            <small>{create ? '当前目录没有子目录' : '当前目录没有可选文稿或目录'}</small>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          {create && (
            <button className="primary" disabled={busy || !name.trim()}>
              创建并打开
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
function WritingRow({
  root,
  row,
  relocate,
}: {
  root: string
  row: Manuscript
  relocate: () => void
}) {
  const [unavailable, setUnavailable] = useState(false)
  const missing = row.detached || unavailable
  const active = useTabStore(
    (s) => !row.detached && s.tabs.find((t) => t.id === s.activeTabId)?.filePath === row.path,
  )
  const state = useAgentStore((s) => {
    const c = s.conversations[row.id]
    if (!c) return ''
    const busy = conversationBusyStatus(c, s.pendingConfirmations)
    return busy === '待确认' ? '等你回复' : (busy ?? (c.runStatus === 'failed' ? '失败' : ''))
  })
  useEffect(() => {
    if (row.detached) return
    let live = true
    async function check() {
      const found = await window.cclinkStudio.fs.stat(row.path).then(
        (s) => s.type === 'file',
        () => false,
      )
      if (live) setUnavailable(!found)
      return found
    }
    const refresh = () => void check()
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      window.removeEventListener('focus', refresh)
    }
  }, [row.path, row.detached, active])
  const path = row.path.slice(root.length + 1)
  return (
    <div className={'writing-row' + (active ? ' selected' : '')}>
      <button
        title={path}
        onClick={() =>
          missing
            ? relocate()
            : void openWriting(root, row.path).catch(async (e) => {
                if (!(await window.cclinkStudio.fs.stat(row.path).catch(() => null))) {
                  setUnavailable(true)
                  relocate()
                } else writingError(e)
              })
        }
      >
        <b>{path.split('/').pop()}</b>
        <small>
          {path.slice(0, Math.max(0, path.lastIndexOf('/'))) || '根目录'} ·{' '}
          {new Date(row.time).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </small>
        {(missing || state) && <em>{missing ? '已找不到 · 重新指定文件' : state}</em>}
      </button>
      <button
        className="writing-remove"
        title="移出列表，保留文件和会话"
        onClick={() => hideManuscript(root, row.id)}
      >
        ×
      </button>
    </div>
  )
}
export function WritingSidebar({ root }: { root: string }) {
  const rows = useDocuments(root).filter((r) => !r.hidden)
  const [picker, setPicker] = useState<'new' | 'open' | Manuscript>()
  const { history, error, show } = useLegacyList(root)
  return (
    <section className="writing-sidebar">
      <div className="sidebar-header">
        <span className="sidebar-header-title">写作</span>
      </div>
      <div className="writing-actions">
        <button className="primary" onClick={() => setPicker('new')}>
          ＋ 新建文稿
        </button>
        <button onClick={() => setPicker('open')}>打开已有</button>
      </div>
      <div className="writing-recent">
        {rows.length ? (
          <small>最近文稿</small>
        ) : (
          <p>还没有文稿。新建一篇，或打开项目里的 Markdown 文件。</p>
        )}
        {rows.map((row) => (
          <WritingRow key={row.id} root={root} row={row} relocate={() => setPicker(row)} />
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
      {!!history.length && (
        <details>
          <summary>历史工作 · {history.length}</summary>
          {history.map(show)}
        </details>
      )}
      {picker && <FilePicker mode={picker} root={root} close={() => setPicker(undefined)} />}
    </section>
  )
}
function pending(item: HistoryListItemDto) {
  return !!item.status && !['done', 'dropped'].includes(item.status)
}

export function ProjectHistoryNotice({ root }: { root: string }) {
  const { notice, setNotice, history, show } = useLegacyList(root, true)
  useEffect(() => {
    if (!notice) return
    return useTabStore.subscribe((current, previous) => {
      if (current.activeTabId !== previous.activeTabId) setNotice(false)
    })
  }, [notice, setNotice])
  if (!notice) return null
  return (
    <aside className="project-history-notice" role="status">
      <button style={{ float: 'right' }} onClick={() => setNotice(false)}>
        知道了
      </button>
      还有未结束的历史工作
      <details>
        <summary>查看文件（{history.filter(pending).length}）</summary>
        <div onClick={() => setNotice(false)}>{history.filter(pending).map(show)}</div>
      </details>
    </aside>
  )
}
function useLegacyList(root: string, notify = false) {
  const [history, setHistory] = useState<HistoryListItemDto[]>([])
  const [notice, setNotice] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const key = 'writing.history.' + JSON.stringify([getWorkspaceStateOwnerKey(), root])
    if (!window.cclinkStudio?.historyFiles || (notify && localStorage.getItem(key))) return
    async function load() {
      const result = await window.cclinkStudio.historyFiles.list()
      if (!live) return
      if (!result.success) {
        setError(result.error)
        return
      }
      setError(result.warning ?? '')
      setHistory(result.data)
      if (notify && result.data.some(pending) && !localStorage.getItem(key)) {
        setNotice(true)
        localStorage.setItem(key, '1')
      }
    }
    const refresh = () => void load().catch(writingError)
    refresh()
    if (notify)
      return () => {
        live = false
      }
    window.addEventListener('focus', refresh)
    const off = window.cclinkStudio.historyFiles.onChanged((r) => {
      if (root === r) refresh()
    })
    return () => {
      live = false
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [root, notify])
  const show = (item: HistoryListItemDto) => (
    <button
      key={item.path}
      title={item.relativePath}
      onClick={() => openProjectDocument(item.path, item.title)}
    >
      {item.relativePath} · {item.status ? HISTORY_STATUS_LABEL[item.status] : '原文'}
    </button>
  )

  return { history, notice, setNotice, error, show }
}
export function HistoryList({ root, mode }: { root: string; mode: string }) {
  const { history, show, error } = useLegacyList(root)
  const items = history.filter((h) => h.mode === mode)
  return (
    <>
      {error && <small role="alert">{error}</small>}
      {!!items.length && (
        <details>
          <summary>历史工作 · {items.length}</summary>
          {items.map(show)}
        </details>
      )}
    </>
  )
}
