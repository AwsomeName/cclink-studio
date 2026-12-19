import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  WECHAT_PAGE_SIZE,
  type InboxRequest,
  type InboxResult,
  type WxContact,
  type WxSession,
} from '@shared/wechat-inbox'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCommandStore } from '../../stores/command-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { ErrorBoundary } from '../../components/common/ErrorBoundary'
import { PanelErrorFallback } from '../../components/common/ErrorFallback'
import {
  IconArrowLeft,
  IconRefresh,
  IconSearch,
  IconUser,
  IconConversation,
  IconChevronRight,
} from '../../components/common/Icons'
import './wechat-inbox.css'

type Query = Exclude<InboxRequest, { action: 'connect' | 'disconnect' }>
type View = {
  visible: boolean
  handle: string
  revision: number
  expire: (message: string) => void
}
type Room = WxContact & { group: boolean; session?: WxSession }
export type WechatStatus = '未连接' | '读取中' | '已连接' | '读取异常' | '数据不全'
type ReportStatus = (status: WechatStatus) => void
type EntryRef = RefObject<HTMLButtonElement | null>
type Filter = '最近' | '好友' | '群聊'

const invoke = async (request: InboxRequest): Promise<InboxResult> => {
  try {
    return await window.cclinkStudio.wechat.inbox(request)
  } catch {
    return { kind: 'error', message: '工作台连接中断，请重新打开个人微信。', disconnected: true }
  }
}
const release = (handle: string) => void invoke({ action: 'disconnect', handle })

// Serial polling per stream. Keep the last good snapshot only for this request and label failures.
function useRead<Q extends Query>(view: View, query: Q, interval: number) {
  type Data = Extract<InboxResult, { kind: Q['action'] }>
  const [state, set] = useState<{ data?: Data; error?: string; updated?: number }>({})
  const { revision, expire } = view
  // The sidebar needs the session list while parked, but not message bodies or members.
  const enabled = view.visible || query.action === 'sessions'
  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let timer: number | undefined
    let running = false
    const fetchNext = async () => {
      if (disposed || running) return
      running = true
      window.clearTimeout(timer)
      const result = await invoke(query)
      running = false
      if (disposed) return
      if (result.kind === 'error' && result.disconnected) {
        expire(result.message)
        return
      }
      if (result.kind === query.action) set({ data: result as Data, updated: Date.now() })
      else
        set((prev) => ({
          ...prev,
          error: result.kind === 'error' ? result.message : '收到意外的查询结果',
        }))
      if (interval)
        timer = window.setTimeout(
          fetchNext,
          result.kind === 'error' ? Math.max(interval, 15000) : interval,
        )
    }
    void fetchNext()
    if (interval) window.addEventListener('focus', fetchNext)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', fetchNext)
    }
  }, [query, interval, revision, expire, enabled])
  return state
}
function stamp(time: number, full = false) {
  const date = new Date(time * 1000)
  if (full) return date.toLocaleString('zh-CN', { hour12: false })
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString('zh-CN')
}
function contains(text: string, term: string) {
  return text.toLowerCase().includes(term.trim().toLowerCase())
}

function Members({ view, id }: { view: View; id: string }) {
  const [term, setTerm] = useState('')
  const query = useMemo(
    () => ({ action: 'members' as const, handle: view.handle, id }),
    [id, view.handle],
  )
  const { data, error } = useRead(view, query, 60000)
  const members =
    data?.rows.filter((m) => contains([m.name, m.id, m.nickname, m.contact].join(' '), term)) || []
  return (
    <section className="wx-members">
      <input
        type="search"
        placeholder="搜索群成员、群昵称"
        aria-label="搜索群成员"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      <small>
        {data
          ? '显示 ' + members.length + ' / ' + data.rows.length + ' 人'
          : !error
            ? '正在读取成员…'
            : ''}
      </small>
      <div className="wx-scroll">
        {members.map((m) => (
          <div key={m.id} className="wx-person">
            <b>
              {m.nickname || m.name}
              {m.owner && ' · 群主'}
            </b>
            <small>
              {[m.contact !== m.nickname ? m.contact : '', m.id].filter(Boolean).join(' · ')}
            </small>
          </div>
        ))}
      </div>
    </section>
  )
}

function MessagePage({
  view,
  id,
  offset,
  move,
}: {
  view: View
  id: string
  offset: number
  move: (offset: number) => void
}) {
  const query = useMemo(
    () => ({ action: 'history' as const, handle: view.handle, id, offset }),
    [view.handle, id, offset],
  )
  const { data, error } = useRead(view, query, offset === 0 ? 4000 : 0)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [term, setTerm] = useState('')
  const messages = data?.rows.filter((m) => contains(m.sender + ' ' + m.text, term)) ?? []
  useLayoutEffect(() => {
    const el = scroll.current
    if (view.visible && el && follow.current) el.scrollTop = el.scrollHeight
  }, [data, term, view.visible])
  return (
    <>
      <div className="wx-pages">
        <button
          disabled={!data?.more || offset >= 1000000}
          onClick={() => move(offset + WECHAT_PAGE_SIZE)}
        >
          更早
        </button>
        <button disabled={!offset} onClick={() => move(offset - WECHAT_PAGE_SIZE)}>
          更新
        </button>
        <button disabled={!offset} onClick={() => move(0)}>
          回到最新
        </button>
        <small>{offset ? '历史第 ' + (1 + offset / WECHAT_PAGE_SIZE) + ' 页' : '最新消息'}</small>
        <input
          type="search"
          aria-label="筛选本页消息"
          placeholder="筛选本页"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
      </div>
      {error && (
        <p role="alert">
          {error}
          {data && ' 正显示上次结果。'}
        </p>
      )}
      {data?.warning && <p role="alert">{data.warning}</p>}
      <div
        ref={scroll}
        className="wx-scroll wx-messages"
        onScroll={(event) => {
          const el = event.currentTarget
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 40
        }}
      >
        {!data && !error && <small>正在读取历史记录…</small>}
        {data && !messages.length && (
          <small>{term ? '本页没有匹配的消息' : '该会话未返回记录'}</small>
        )}
        {messages.map((m) => (
          <article key={JSON.stringify([m.id, m.time, m.senderId])}>
            <div>
              <strong title={m.senderId}>{m.sender || '未标记发言人'}</strong>
              <time>{stamp(m.time, true)}</time>
            </div>
            <div className="wx-text">{m.text || '[' + m.type + ']'}</div>
          </article>
        ))}
      </div>
      <div className="wx-foot">
        <small>
          {messages.length} 条 · {offset ? '查看历史时会话列表仍在刷新' : '每 4 秒检查新消息'}
        </small>
        <button
          onClick={() => {
            if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
          }}
        >
          本页底部 ↓
        </button>
      </div>
    </>
  )
}

function Thread({ view, room, back }: { view: View; room: Room; back: () => void }) {
  const [members, setMembers] = useState(false)
  const [offset, setOffset] = useState(0)
  return (
    <div className="wx-pane">
      <div className="wx-room">
        <button onClick={back} aria-label="返回会话列表" title="返回会话列表">
          <IconArrowLeft />
        </button>
        <div>
          <b>{room.name}</b>
          <small>{room.id}</small>
        </div>
        {room.group && (
          <button onClick={() => setMembers(!members)}>{members ? '聊天记录' : '群成员'}</button>
        )}
      </div>
      {members ? (
        <Members view={view} id={room.id} />
      ) : (
        <MessagePage key={offset} view={view} id={room.id} offset={offset} move={setOffset} />
      )}
    </div>
  )
}

function Directory({
  onStatus,
  view,
  disconnect,
  refresh,
}: {
  view: View
  onStatus: ReportStatus
  disconnect: () => void
  refresh: () => void
}) {
  const [filter, setFilter] = useState<Filter>('最近')
  const [term, setTerm] = useState('')
  const [selected, select] = useState('')
  const [limit, setLimit] = useState(100)
  const list = useRef<HTMLDivElement>(null)
  const sq = useMemo(() => ({ action: 'sessions' as const, handle: view.handle }), [view.handle])
  const cq = useMemo(() => ({ action: 'contacts' as const, handle: view.handle }), [view.handle])
  const sessions = useRead(view, sq, 4000)
  const contacts = useRead(view, cq, 60000)
  const rooms = useMemo(() => {
    const byId = new Map<string, Room>()
    for (const s of sessions.data?.rows || [])
      byId.set(s.id, { id: s.id, name: s.name, group: s.group, session: s })
    const friends = (contacts.data?.rows || []).map((c) => {
      const room = { ...c, group: false, session: byId.get(c.id)?.session }
      byId.set(c.id, room)
      return room
    })
    const recent = (sessions.data?.rows || [])
      .map((r) => byId.get(r.id)!)
      .sort((a, b) => (b.session?.time || 0) - (a.session?.time || 0))
    return { byId, 最近: recent, 好友: friends, 群聊: recent.filter((r) => r.group) }
  }, [sessions.data, contacts.data])
  const room = rooms.byId.get(selected)
  const shown = rooms[filter].filter((r) =>
    contains(r.name + ' ' + r.id + ' ' + (r.session?.summary || ''), term),
  )
  const warnings = [
    sessions.error,
    contacts.error,
    sessions.data?.warning,
    contacts.data?.warning,
  ].filter(Boolean)
  const connection: WechatStatus =
    sessions.error || contacts.error
      ? '读取异常'
      : !sessions.data || !contacts.data
        ? '读取中'
        : warnings.length
          ? '数据不全'
          : '已连接'
  useEffect(() => onStatus(connection), [onStatus, connection])
  const status =
    sessions.error || contacts.error
      ? '读取异常'
      : !sessions.data || !contacts.data
        ? '正在读取…'
        : '会话更新于 ' + new Date(sessions.updated!).toLocaleTimeString('zh-CN', { hour12: false })
  const resetList = () => {
    setLimit(100)
    if (list.current) list.current.scrollTop = 0
  }
  return (
    <>
      <div className="wx-top">
        <small role="status">{status}</small>
        <button onClick={refresh} title="刷新会话、联系人和当前页">
          <IconRefresh size={14} /> 刷新
        </button>
        <button onClick={disconnect}>断开</button>
      </div>
      {warnings.length > 0 && (
        <p role="alert">
          {[...new Set(warnings)].join(' · ')}
          {(sessions.error && sessions.data) || (contacts.error && contacts.data)
            ? ' 当前保留上次结果。'
            : ''}
        </p>
      )}
      <div className={'wx-body' + (room ? ' has-room' : '')}>
        <div className="wx-sidebar">
          <div className="wx-search">
            <IconSearch size={14} />
            <input
              type="search"
              value={term}
              onChange={(e) => {
                setTerm(e.target.value)
                resetList()
              }}
              aria-label="搜索会话"
              placeholder="名称、ID 或最近消息"
            />
          </div>
          <nav>
            {(['最近', '好友', '群聊'] as const).map((f) => (
              <button
                key={f}
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f)
                  resetList()
                }}
              >
                {f}
              </button>
            ))}
          </nav>
          <div className="wx-scroll" ref={list}>
            {shown.slice(0, limit).map((r) => (
              <button
                key={r.id}
                className="wx-row"
                aria-pressed={r.id === selected}
                onClick={() => select(r.id)}
              >
                <span>
                  <b>{r.name}</b>
                  {!!r.session?.time && <time>{stamp(r.session.time)}</time>}
                </span>
                <small>
                  {r.group ? '群 · ' : ''}
                  {r.id}
                </small>
                {r.session && (
                  <span>
                    <small>{r.session.summary}</small>
                    {r.session.unread > 0 && <i>{r.session.unread}</i>}
                  </span>
                )}
              </button>
            ))}
            {!shown.length && (
              <small className="wx-empty">
                {(filter === '好友' ? contacts : sessions).data ? '没有匹配的记录' : status}
              </small>
            )}
            {shown.length > limit && (
              <button className="wx-more" onClick={() => setLimit((n) => n + 100)}>
                继续显示 · 共 {shown.length} 条
              </button>
            )}
          </div>
        </div>
        {room ? (
          <Thread key={room.id} room={room} view={view} back={() => select('')} />
        ) : (
          <div className="wx-placeholder">
            <IconUser size={30} />
            <b>选择好友或群聊</b>
            <small>本机只读 · 换号前请断开</small>
          </div>
        )}
      </div>
    </>
  )
}

export function WechatEntry({ entryRef, status }: { entryRef: EntryRef; status: WechatStatus }) {
  const execute = useCommandStore((s) => s.executeCommand)
  return (
    <button
      type="button"
      ref={entryRef}
      className="wx-entry"
      aria-label="个人微信"
      aria-controls="studio-wechat-page"
      onClick={() => void execute('workbench.wechatInbox', { source: 'toolbar' })}
    >
      <IconConversation size={18} />
      <b>个人微信</b>
      <small data-state={status}>{status}</small>
      <IconChevronRight size={13} />
    </button>
  )
}

export function WechatInbox({
  visible,
  entryRef,
  onStatus,
}: {
  visible: boolean
  entryRef: EntryRef
  onStatus: ReportStatus
}) {
  const back = useRef<HTMLButtonElement>(null)
  const leave = useCallback(() => {
    useAppPageStore.getState().showWorkbench()
    requestAnimationFrame(() => entryRef.current?.focus({ preventScroll: true }))
  }, [entryRef])
  useFloatingSurfaceRegistration(visible)
  useEffect(() => {
    if (!visible) return
    back.current?.focus({ preventScroll: true })
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        useCommandStore.getState().paletteOpen ||
        useContextMenuStore.getState().open ||
        document.querySelector('[role="dialog"]:not([hidden]), [aria-modal="true"]')
      )
        return
      event.preventDefault()
      leave()
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [visible, leave])
  return (
    <section id="studio-wechat-page" className="wx-inbox" aria-label="个人微信" hidden={!visible}>
      <header className="wx-heading">
        <IconConversation size={19} />
        <b>个人微信</b>
        <small>本机只读</small>
        <button type="button" ref={back} onClick={leave} title="返回工作台（Esc）">
          <IconArrowLeft size={14} />
          返回工作台
        </button>
      </header>
      <ErrorBoundary
        fallback={(error, retry) => (
          <PanelErrorFallback error={error} retry={retry} title="个人微信" />
        )}
      >
        <InboxContent visible={visible} onStatus={onStatus} />
      </ErrorBoundary>
    </section>
  )
}

function InboxContent({ visible, onStatus }: { visible: boolean; onStatus: ReportStatus }) {
  const [handle, setHandle] = useState('')
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const live = useRef(false)
  const lease = useRef('')
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      if (lease.current) release(lease.current)
      onStatus('未连接')
    }
  }, [onStatus])
  const end = useCallback(
    (message: string) => {
      if (lease.current) release(lease.current)
      lease.current = ''
      setHandle('')
      setError(message)
      onStatus('未连接')
    },
    [onStatus],
  )
  async function connect(browse: boolean) {
    setBusy(true)
    setError('')
    const result = await invoke({ action: 'connect', browse })
    if (!live.current) {
      if (result.kind === 'connected') release(result.handle)
      return
    }
    setBusy(false)
    if (result.kind === 'connected') {
      lease.current = result.handle
      setHandle(result.handle)
    }
    if (result.kind === 'error') setError(result.message)
  }
  return (
    <>
      {handle ? (
        <Directory
          key={handle}
          view={{ visible, handle, revision, expire: end }}
          onStatus={onStatus}
          disconnect={() => end('')}
          refresh={() => refresh((n) => n + 1)}
        />
      ) : (
        <div className="wx-welcome">
          <IconConversation size={40} />
          <h2>连接个人微信</h2>
          <span>读取本机已连接的 wx-cli-again，查看联系人、群成员与聊天记录。</span>
          <span>返回工作台后继续刷新会话，点「断开」停止读取。</span>
          <div>
            <button className="wx-primary" disabled={busy} onClick={() => void connect(false)}>
              {busy ? '等待确认…' : '连接本机 wx'}
            </button>
            <button disabled={busy} onClick={() => void connect(true)}>
              选择程序…
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </>
  )
}
