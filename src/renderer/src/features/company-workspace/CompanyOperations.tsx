import { useCallback, useEffect, useRef, useState } from 'react'
import type { CompanyWorkspaceSnapshot } from '@shared/company-workspace/company-workspace-types'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import {
  openResolvedWebResourceTab,
  resolveAndOpenWebResourceTab,
} from '../web-resources/web-resource-tab'
import {
  metricDelta,
  workUrlMatchesSite,
  parseCount,
  verifiedPublications,
  type OperationState,
} from './company-operations-model'
import { appendOperation, loadOperations } from './company-operations-store'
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

function accountOf(item: Publication): string | undefined {
  return item.accountId
}

function Work({
  workspaceRef,
  item,
  accounts,
  openPublication,
  onBack,
}: {
  workspaceRef: LocalWorkspaceRef
  item: Publication
  accounts: CompanyWebAccountRow[]
  openPublication(id: string, title: string): void
  onBack(): void
}): React.ReactElement {
  const [state, setState] = useState<OperationState>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [readAt, setReadAt] = useState('')
  const [author, setAuthor] = useState('')
  const [text, setText] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const token = useRef(0)
  const path = workspaceRef.path
  const accountId = accountOf(item)
  const account = accounts.find((row) => row.account.id === accountId)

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
    setState(EMPTY)
    void reload()
    return () => {
      token.current++
    }
  }, [reload])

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
    if (await write({ type: 'metrics', readAt: when.toISOString(), ...values })) setInputs({})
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

  return (
    <li className="ops-work">
      <button onClick={onBack}>← 返回作品列表</button>
      <h3>{item.title}</h3>
      <p className="company-muted">
        {account ? `${account.website.name} · ${account.account.label}` : '账号未记录'}
        {item.observedAt && ` · 核验于 ${item.observedAt.slice(0, 16).replace('T', ' ')}`}
      </p>
      <p>
        作品链接：<code>{item.url}</code>{' '}
        <button onClick={() => void copy(item.url ?? '')}>复制链接</button>{' '}
        <button onClick={() => void openWork()} disabled={!accountId}>
          用该账号打开作品页
        </button>{' '}
        <button onClick={() => void openAccount()} disabled={!accountId}>
          打开账号主页
        </button>{' '}
        <button onClick={() => openPublication(item.id, item.title)}>打开发布任务</button>
      </p>
      <div className="ops-metrics">
        {FIELDS.map(([key, label]) => (
          <span key={key}>
            {label}：{state.latest?.[key] ?? '未记录'}
            {metricDelta(state.metrics, key) !== null &&
              ` (${metricDelta(state.metrics, key)! >= 0 ? '+' : ''}${metricDelta(state.metrics, key)})`}
          </span>
        ))}
      </div>
      <p className="company-muted">
        数据为手工录入，不会自动同步
        {state.latest && `；最近读取 ${state.latest.readAt.slice(0, 16).replace('T', ' ')}`}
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
                {FIELDS.map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...state.metrics].reverse().map((p, i) => (
                <tr key={p.readAt + i}>
                  <td>{p.readAt.slice(0, 16).replace('T', ' ')}</td>
                  {FIELDS.map(([key]) => (
                    <td key={key}>{p[key] ?? '-'}</td>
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
              {c.repliedAt
                ? `已人工确认回复 ${c.repliedAt.slice(0, 16).replace('T', ' ')}`
                : '我已在平台回复'}
            </button>
          </div>
        </div>
      ))}
      {!state.comments.length && <p className="company-muted">还没有录入评论。</p>}
      <div className="ops-form">
        <input value={author} placeholder="评论人" onChange={(e) => setAuthor(e.target.value)} />
        <input value={text} placeholder="评论内容" onChange={(e) => setText(e.target.value)} />
        <button
          disabled={busy || !text.trim()}
          onClick={() =>
            void write({
              type: 'comment',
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

/** Operations over WebAffair-verified publications; every number and reply mark is user-entered. */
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
  const [selectedId, setSelectedId] = useState<string | null>(initialPublicationId ?? null)
  useEffect(() => {
    setSelectedId(initialPublicationId ?? null)
  }, [initialPublicationId, workspaceRef.path])
  const selected = works.find((item) => item.id === selectedId)
  if (selected)
    return (
      <div className="company-operations">
        <ul className="company-publications">
          <Work
            key={workspaceRef.path + '\n' + selected.id}
            workspaceRef={workspaceRef}
            item={selected}
            accounts={accounts}
            openPublication={openPublication}
            onBack={() => setSelectedId(null)}
          />
        </ul>
      </div>
    )
  return (
    <div className="company-operations">
      <p className="company-muted">
        仅显示已在平台读回并核验、带公开链接的作品。指标和回复状态由你手工记录，不会自动同步，也不会替你回复。
      </p>
      {works.length ? (
        <ul className="company-publications">
          {works.map((item) => (
            <li key={item.id}>
              <div>
                <strong>{item.title}</strong>
                <p className="company-muted">
                  {[
                    accounts.find((row) => row.account.id === item.accountId)?.account.label,
                    item.observedAt && '核验于 ' + item.observedAt.slice(0, 16).replace('T', ' '),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button onClick={() => setSelectedId(item.id)}>查看效果与互动</button>
            </li>
          ))}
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
