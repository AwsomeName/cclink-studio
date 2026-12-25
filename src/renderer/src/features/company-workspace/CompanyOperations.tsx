import { useCallback, useEffect, useRef, useState } from 'react'
import type { CompanyWorkspaceSnapshot } from '@shared/company-workspace/company-workspace-types'
import { isPublicationMetricsPlatform } from '@shared/ipc/publication-metrics'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import {
  openResolvedWebResourceTab,
  resolveAndOpenWebResourceTab,
} from '../web-resources/web-resource-tab'
import {
  formatMetric,
  isStale,
  loadAutoRefresh,
  metricDelta,
  metricDeltaApproximate,
  saveAutoRefresh,
  workUrlMatchesSite,
  parseCount,
  verifiedPublications,
  type MetricsPoint,
  type OperationState,
  type PageReadOutcome,
} from './company-operations-model'
import { appendOperation, loadOperations, readFromPageAndRecord } from './company-operations-store'
import type { CompanyWebAccountRow } from './use-company-sources'
import './company-operations.css'

type Publication = CompanyWorkspaceSnapshot['publications'][number]
const EMPTY: OperationState = { metrics: [], latest: null, comments: [] }
const FIELDS = [
  ['views', '播放/阅读'],
  ['likes', '点赞'],
  ['favorites', '收藏'],
  ['comments', '评论'],
] as const
/** 自动更新只在本模块打开期间检查；同一次打开里每个作品最多自动读一次。 */
const AUTO_CHECK_MS = 30 * 60 * 1000

type RunState = { kind: 'waiting' | 'running' | 'stopped' } | PageReadOutcome

function accountOf(item: Publication): string | undefined {
  return item.accountId
}

function canReadPage(item: Publication): boolean {
  return isPublicationMetricsPlatform(item.adapterId)
}

function timeText(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ')
}

function runText(run: RunState): string {
  if (!('message' in run))
    return run.kind === 'waiting'
      ? '等待读取'
      : run.kind === 'running'
        ? '正在读取…'
        : '已停止，未读取'
  return run.kind === 'failed' ? '失败：' + run.message : run.message
}

function Work({
  workspaceRef,
  item,
  accounts,
  revision,
  batchRunning,
  onRecorded,
  openPublication,
  onBack,
}: {
  workspaceRef: LocalWorkspaceRef
  item: Publication
  accounts: CompanyWebAccountRow[]
  revision: number
  batchRunning: boolean
  onRecorded(): void
  openPublication(id: string, title: string): void
  onBack(): void
}): React.ReactElement {
  const [state, setState] = useState<OperationState>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pageBusy, setPageBusy] = useState(false)
  const [pageNote, setPageNote] = useState<PageReadOutcome | null>(null)
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [readAt, setReadAt] = useState('')
  const [author, setAuthor] = useState('')
  const [text, setText] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const token = useRef(0)
  const alive = useRef(true)
  const path = workspaceRef.path
  const accountId = accountOf(item)
  const account = accounts.find((row) => row.account.id === accountId)
  const supported = canReadPage(item)

  const reload = useCallback(async () => {
    const mine = ++token.current
    try {
      const next = await loadOperations(path, item.id)
      if (mine === token.current) {
        setState(next)
        setError(null)
      }
    } catch (reason) {
      if (mine === token.current)
        setError(reason instanceof Error ? reason.message : '读取运营记录失败')
    }
  }, [path, item.id])

  useEffect(() => {
    alive.current = true
    setState(EMPTY)
    void reload()
    return () => {
      alive.current = false
      token.current++
    }
  }, [reload])

  // 「全部更新」或自动更新写入新记录后，同步刷新正在查看的作品。
  useEffect(() => {
    if (revision) void reload()
  }, [revision, reload])

  const write = async (event: Parameters<typeof appendOperation>[2]): Promise<boolean> => {
    setBusy(true)
    try {
      await appendOperation(path, item.id, event)
      await reload()
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败')
      return false
    } finally {
      setBusy(false)
    }
  }

  const saveMetrics = async (): Promise<void> => {
    const values: Record<(typeof FIELDS)[number][0], number | null> = {
      views: null,
      likes: null,
      favorites: null,
      comments: null,
    }
    for (const [key, label] of FIELDS) {
      const parsed = parseCount(inputs[key] ?? '')
      if (!parsed.ok) return setError(`${label} 需为非负整数`)
      values[key] = parsed.value
    }
    if (Object.values(values).every((v) => v === null)) return setError('至少填写一项指标')
    const when = readAt ? new Date(readAt) : new Date()
    if (Number.isNaN(when.getTime())) return setError('读取时间无效')
    if (
      await write({
        type: 'metrics',
        source: 'manual',
        approx: [],
        readAt: when.toISOString(),
        ...values,
      })
    )
      setInputs({})
  }

  /** 主进程用该作品的发布账号在后台打开已核验链接读取，读完自动关闭页面。 */
  const readPage = async (): Promise<void> => {
    setPageBusy(true)
    setPageNote(null)
    const outcome = await readFromPageAndRecord(workspaceRef, item.id)
    if (!alive.current) return
    setPageBusy(false)
    setPageNote(outcome)
    if (outcome.kind === 'complete' || outcome.kind === 'partial') {
      await reload()
      onRecorded()
    }
  }

  const openAccount = async (): Promise<void> => {
    if (!accountId) return setError('该作品未记录发布账号，请在发布任务里打开作品')
    try {
      await resolveAndOpenWebResourceTab(accountId, workspaceRef, { matchEntry: true })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法打开账号页面')
    }
  }

  /** Open the verified work URL under the account's own profile, only on the account's site. */
  const openWork = async (): Promise<void> => {
    const url = item.url?.trim()
    if (!accountId || !account || !url) return openAccount()
    if (!workUrlMatchesSite(url, account.website.origin)) {
      await openAccount()
      setError('作品链接与账号网站不在同一 HTTPS 域名，已打开账号主页，请复制链接后手动核对打开')
      return
    }
    const scope = useTabStore.getState().tabScope
    try {
      const result = await window.cclinkStudio.webResources.resolveLaunch({
        workspaceRef,
        accountId,
      })
      if (scope !== useTabStore.getState().tabScope) throw new Error('来源页面已切换')
      if (!result.success) throw new Error(result.error.message)
      const d = result.data
      if (
        d.webResourceRef.accountId !== accountId ||
        d.browserProfileId !== account.account.browserProfileId ||
        !workUrlMatchesSite(d.entryUrl, account.website.origin)
      ) {
        await openAccount()
        setError('账号信息已变化，已改开账号主页；请复制链接后手动核对')
        return
      }
      openResolvedWebResourceTab({ ...d, entryUrl: url }, workspaceRef)
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法打开作品页')
    }
  }

  const copy = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      setError('复制失败，请手动选择文本')
    }
  }

  const delta = (key: (typeof FIELDS)[number][0]): string => {
    const d = metricDelta(state.metrics, key)
    if (d === null) return ''
    const approx = metricDeltaApproximate(state.metrics, key) ? '约 ' : ''
    return ` (${approx}${d >= 0 ? '+' : ''}${d})`
  }

  return (
    <li className="ops-work">
      <button onClick={onBack}>← 返回作品列表</button>
      <h3>{item.title}</h3>
      <p className="company-muted">
        {account ? `${account.website.name} · ${account.account.label}` : '账号未记录'}
        {item.observedAt && ` · 核验于 ${timeText(item.observedAt)}`}
      </p>
      <p>
        作品链接：<code>{item.url}</code>{' '}
        <button onClick={() => void copy(item.url ?? '')}>复制链接</button>{' '}
        <button
          onClick={() => void readPage()}
          disabled={!supported || !accountId || pageBusy || batchRunning}
        >
          {pageBusy ? '正在读取…' : '从作品页读取'}
        </button>{' '}
        <button onClick={() => void openWork()} disabled={!accountId}>
          用该账号打开作品页
        </button>{' '}
        <button onClick={() => void openAccount()} disabled={!accountId}>
          打开账号主页
        </button>{' '}
        <button onClick={() => openPublication(item.id, item.title)}>打开发布任务</button>
      </p>
      {pageNote && (
        <p className={pageNote.kind === 'failed' ? 'ops-error' : 'company-muted'}>
          {pageNote.kind === 'failed' ? '读取失败：' + pageNote.message : pageNote.message}
        </p>
      )}
      <div className="ops-metrics">
        {FIELDS.map(([key, label]) => (
          <span key={key}>
            {label}：{formatMetric(state.latest, key)}
            {delta(key)}
          </span>
        ))}
      </div>
      <p className="company-muted">
        {state.latest
          ? `最近一次${state.latest.source === 'page' ? '从作品页读取' : '手工录入'}：${timeText(state.latest.readAt)}`
          : '还没有记录'}
        {supported
          ? '。读取时在后台临时打开作品页，读完自动关闭；带“约”的是页面只显示的约数'
          : '。该平台暂不支持自动读取，请手工录入'}
      </p>
      <div className="ops-form">
        {FIELDS.map(([key, label]) => (
          <input
            key={key}
            inputMode="numeric"
            placeholder={label}
            value={inputs[key] ?? ''}
            onChange={(e) => setInputs({ ...inputs, [key]: e.target.value })}
          />
        ))}
        <input type="datetime-local" value={readAt} onChange={(e) => setReadAt(e.target.value)} />
        <button disabled={busy} onClick={() => void saveMetrics()}>
          记录指标
        </button>
      </div>
      {state.metrics.length > 0 && (
        <details>
          <summary>历史趋势（{state.metrics.length} 次）</summary>
          <table>
            <thead>
              <tr>
                <th>读取时间</th>
                <th>来源</th>
                {FIELDS.map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...state.metrics].reverse().map((p, i) => (
                <tr key={p.readAt + i}>
                  <td>{timeText(p.readAt)}</td>
                  <td>{p.source === 'page' ? '作品页' : '手工'}</td>
                  {FIELDS.map(([key]) => (
                    <td key={key}>{formatMetric(p, key, '-')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      <h4>评论与回复</h4>
      {state.comments.map((c) => (
        <div key={c.commentId} className="ops-comment">
          <p>
            <strong>{c.author || '匿名'}</strong>：{c.text}
            {c.source === 'page' && <span className="company-muted"> · 来自作品页</span>}
          </p>
          <textarea
            placeholder="回复草稿"
            value={drafts[c.commentId] ?? c.reply}
            onChange={(e) => setDrafts({ ...drafts, [c.commentId]: e.target.value })}
          />
          <div className="company-actions">
            <button
              disabled={busy}
              onClick={() =>
                void write({
                  type: 'reply-draft',
                  commentId: c.commentId,
                  text: drafts[c.commentId] ?? c.reply,
                }).then((ok) => ok && setDrafts(({ [c.commentId]: _drop, ...rest }) => rest))
              }
            >
              保存草稿
            </button>
            <button disabled={!c.reply.trim()} onClick={() => void copy(c.reply)}>
              复制回复
            </button>
            <button
              disabled={
                busy || !c.reply.trim() || !!c.repliedAt || drafts[c.commentId] !== undefined
              }
              onClick={() => void write({ type: 'reply-confirmed', commentId: c.commentId })}
            >
              {c.repliedAt ? `已人工确认回复 ${timeText(c.repliedAt)}` : '我已在平台回复'}
            </button>
          </div>
        </div>
      ))}
      {!state.comments.length && <p className="company-muted">还没有评论记录。</p>}
      <div className="ops-form">
        <input value={author} placeholder="评论人" onChange={(e) => setAuthor(e.target.value)} />
        <input value={text} placeholder="评论内容" onChange={(e) => setText(e.target.value)} />
        <button
          disabled={busy || !text.trim()}
          onClick={() =>
            void write({
              type: 'comment',
              source: 'manual',
              commentId: crypto.randomUUID(),
              author: author.trim(),
              text: text.trim(),
            }).then((ok) => {
              if (ok) {
                setText('')
                setAuthor('')
              }
            })
          }
        >
          录入评论
        </button>
      </div>
      {error && <p className="ops-error">{error}</p>}
    </li>
  )
}

/**
 * Operations over WebAffair-verified publications. Metrics come from a read of the public work
 * page (CSDN, Zhihu, Juejin) or from manual entry; replies are always confirmed by the user.
 */
export function CompanyOperations({
  workspaceRef,
  publications,
  accounts,
  openPublication,
  initialPublicationId,
}: {
  workspaceRef: LocalWorkspaceRef
  publications: CompanyWorkspaceSnapshot['publications']
  accounts: CompanyWebAccountRow[]
  openPublication: (id: string, title: string) => void
  initialPublicationId?: string
}): React.ReactElement {
  const works = verifiedPublications(publications)
  const readable = works.filter(canReadPage)
  const path = workspaceRef.path
  const workKey = works.map((item) => item.id).join('\n')
  const readableKey = readable.map((item) => item.id).join('\n')
  const [selectedId, setSelectedId] = useState<string | null>(initialPublicationId ?? null)
  const [lastRead, setLastRead] = useState<Record<string, MetricsPoint | null> | null>(null)
  const [runs, setRuns] = useState<Record<string, RunState>>({})
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [revision, setRevision] = useState(0)
  const [autoRefresh, setAutoRefresh] = useState(() => loadAutoRefresh(path))
  const [autoTick, setAutoTick] = useState(0)
  const runningRef = useRef(false)
  const stopRef = useRef(false)
  const autoTried = useRef(new Set<string>())

  useEffect(() => {
    setSelectedId(initialPublicationId ?? null)
  }, [initialPublicationId, path])

  useEffect(() => {
    setAutoRefresh(loadAutoRefresh(path))
    autoTried.current = new Set()
    setRuns({})
    return () => {
      // 切换工作空间或离开运营模块：不再开始下一条，正在读的那条读完即止。
      stopRef.current = true
    }
  }, [path])

  useEffect(() => {
    let cancelled = false
    const ids = workKey ? workKey.split('\n') : []
    void Promise.all(
      ids.map(async (id) => {
        try {
          return [id, (await loadOperations(path, id)).latest] as const
        } catch {
          return [id, null] as const
        }
      }),
    ).then((entries) => {
      if (!cancelled) setLastRead(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
  }, [path, workKey, revision])

  /** 逐个串行读取；停止后不再开始下一条，正在读的那条读完为止。 */
  const runQueue = useCallback(
    async (ids: string[]): Promise<void> => {
      if (runningRef.current || !ids.length) return
      runningRef.current = true
      stopRef.current = false
      setRunning(true)
      setStopping(false)
      setRuns((prev) => ({
        ...prev,
        ...Object.fromEntries(ids.map((id) => [id, { kind: 'waiting' } as RunState])),
      }))
      let index = 0
      for (; index < ids.length && !stopRef.current; index++) {
        const id = ids[index]
        setRuns((prev) => ({ ...prev, [id]: { kind: 'running' } }))
        const outcome = await readFromPageAndRecord(workspaceRef, id)
        setRuns((prev) => ({ ...prev, [id]: outcome }))
        if (outcome.kind === 'complete' || outcome.kind === 'partial') setRevision((n) => n + 1)
      }
      const rest = new Set(ids.slice(index))
      if (rest.size)
        setRuns((prev) =>
          Object.fromEntries(
            Object.entries(prev).map(([id, run]) => [
              id,
              rest.has(id) && run.kind === 'waiting' ? ({ kind: 'stopped' } as RunState) : run,
            ]),
          ),
        )
      runningRef.current = false
      setRunning(false)
      setStopping(false)
    },
    [workspaceRef],
  )

  const updateAll = (): void => {
    setRuns(
      Object.fromEntries(
        works
          .filter((item) => !canReadPage(item))
          .map((item) => [
            item.id,
            { kind: 'unsupported', message: '该平台暂不支持自动读取，请手工录入' } as RunState,
          ]),
      ),
    )
    void runQueue(readable.map((item) => item.id))
  }

  const stop = (): void => {
    stopRef.current = true
    setStopping(true)
  }

  const toggleAuto = (enabled: boolean): void => {
    saveAutoRefresh(path, enabled)
    setAutoRefresh(enabled)
  }

  // 只在应用打开且停留在运营模块时检查；不是后台调度，离开模块即停止。
  useEffect(() => {
    if (!autoRefresh) return
    const timer = setInterval(() => setAutoTick((n) => n + 1), AUTO_CHECK_MS)
    return () => clearInterval(timer)
  }, [autoRefresh])

  useEffect(() => {
    if (!autoRefresh || !lastRead || runningRef.current || !readableKey) return
    const now = Date.now()
    const due = readableKey
      .split('\n')
      .filter((id) => !autoTried.current.has(id) && isStale(lastRead[id] ?? null, now))
    if (!due.length) return
    for (const id of due) autoTried.current.add(id)
    void runQueue(due)
  }, [autoRefresh, lastRead, autoTick, readableKey, runQueue])

  const selected = works.find((item) => item.id === selectedId)
  if (selected)
    return (
      <div className="company-operations">
        <ul className="company-publications">
          <Work
            key={path + '\n' + selected.id}
            workspaceRef={workspaceRef}
            item={selected}
            accounts={accounts}
            revision={revision}
            batchRunning={running}
            onRecorded={() => setRevision((n) => n + 1)}
            openPublication={openPublication}
            onBack={() => setSelectedId(null)}
          />
        </ul>
      </div>
    )
  return (
    <div className="company-operations">
      <p className="company-muted">
        仅显示已在平台读回并核验、带公开链接的作品。CSDN、知乎、掘金可从作品页读取指标和当前可见评论（在后台临时打开作品页，读完自动关闭），其他平台手工记录。不会替你回复。
      </p>
      {works.length > 0 && (
        <div className="company-actions">
          {running ? (
            <button onClick={stop} disabled={stopping}>
              {stopping ? '停止中，等当前作品读完' : '停止'}
            </button>
          ) : (
            <button onClick={updateAll} disabled={!readable.length}>
              全部更新
            </button>
          )}
          <label>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => toggleAuto(e.target.checked)}
            />{' '}
            超过 24 小时自动更新（只在 Studio 打开且停留在本页时执行，默认关闭）
          </label>
        </div>
      )}
      {works.length ? (
        <ul className="company-publications">
          {works.map((item) => {
            const run = runs[item.id]
            const latest = lastRead?.[item.id]
            return (
              <li key={item.id}>
                <div>
                  <strong>{item.title}</strong>
                  <p className="company-muted">
                    {[
                      accounts.find((row) => row.account.id === item.accountId)?.account.label,
                      item.observedAt && '核验于 ' + timeText(item.observedAt),
                      latest &&
                        `上次${latest.source === 'page' ? '读取' : '录入'} ${timeText(latest.readAt)}`,
                      !canReadPage(item) && '手工记录',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {run && (
                    <p className={run.kind === 'failed' ? 'ops-error' : 'company-muted'}>
                      {runText(run)}
                    </p>
                  )}
                </div>
                <button onClick={() => setSelectedId(item.id)}>查看效果与互动</button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p>还没有已核验且带链接的作品。</p>
      )}
      {initialPublicationId && !selected && (
        <p className="ops-error">指定的作品未核验发布或没有链接，无法记录运营数据。</p>
      )}
    </div>
  )
}
