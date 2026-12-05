import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ComputeSlotAccount,
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotResult,
  ComputeSlotRuntime,
  ComputeSlotSource,
} from '@shared/compute-slots'
import {
  NODE_STATUS,
  PERIOD_LABEL,
  RUNTIME_STATUS,
  SOURCE_LABEL,
  boardSummary,
  formatRelative,
  formatReset,
  isHiddenByDefault,
  usedTone,
} from './compute-slots-view'
import './compute-slots.css'

const AUTO_REFRESH_AFTER_MS = 60_000
let lastFullRefreshAt = 0

type Filter = 'all' | ComputeSlotSource

/** 设置 → AI 与服务 → 算力位：read-only, on-demand view of every machine's agents and quotas. */
export function ComputeSlotsSettings(): React.ReactElement {
  const api = window.cclinkStudio.computeSlots
  const [board, setBoard] = useState<ComputeSlotBoard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<Filter>('all')
  const [adding, setAdding] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)

  const apply = useCallback((result: ComputeSlotResult<ComputeSlotBoard>): boolean => {
    if (!mounted.current) return false
    if (result.success) {
      setBoard(result.value)
      setError(null)
      return true
    }
    setError(result.error.message)
    return false
  }, [])

  const run = useCallback(
    async (key: string, action: () => Promise<ComputeSlotResult<ComputeSlotBoard>>) => {
      setBusy((current) => new Set(current).add(key))
      try {
        return apply(await action())
      } finally {
        if (mounted.current) {
          setBusy((current) => {
            const next = new Set(current)
            next.delete(key)
            return next
          })
        }
      }
    },
    [apply],
  )

  const refreshAll = useCallback(() => {
    lastFullRefreshAt = Date.now()
    return run('*', () => api.refresh({}))
  }, [api, run])

  useEffect(() => {
    mounted.current = true
    void api.getBoard().then((result) => {
      apply(result)
      // Opening the page probes only when the last full refresh is older than a minute.
      if (result.success && Date.now() - lastFullRefreshAt > AUTO_REFRESH_AFTER_MS) {
        void refreshAll()
      }
    })
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      mounted.current = false
      window.clearInterval(timer)
      void api.cancel({})
    }
  }, [api, apply, refreshAll])

  const summary = useMemo(() => boardSummary(board?.nodes ?? []), [board])
  const nodes = (board?.nodes ?? []).filter((node) => filter === 'all' || node.source === filter)
  const refreshingAll = busy.has('*')

  return (
    <div className="compute-slots">
      <div className="cs-header">
        <div>
          <h2>算力位</h2>
          <p className="cs-muted">
            每台电脑上有哪些
            AI、什么账号、额度用了多少。只在你刷新时探测，只读，不派活；数据是观测快照，不作授权或计费依据。
          </p>
        </div>
        <div className="cs-actions">
          <button onClick={() => setAdding(true)}>＋ 添加机器</button>
          {refreshingAll ? (
            <button onClick={() => void api.cancel({})}>取消刷新</button>
          ) : (
            <button className="cs-primary" onClick={() => void refreshAll()}>
              全部刷新
            </button>
          )}
        </div>
      </div>

      <div className="cs-toolbar">
        <span className="cs-muted">
          {summary.online}/{summary.total} 台在线 · {summary.ready} 个 AI 可用
          {summary.tight > 0 ? ` · ${summary.tight} 个额度紧张` : ''} · 上次全部刷新{' '}
          {formatRelative(board?.refreshedAt ?? null, now)}
        </span>
        <div className="cs-filters" role="group" aria-label="按来源筛选">
          {(['all', 'local', 'codexhost'] as Filter[]).map((item) => (
            <button key={item} aria-pressed={filter === item} onClick={() => setFilter(item)}>
              {item === 'all' ? '全部' : SOURCE_LABEL[item]}
            </button>
          ))}
        </div>
      </div>

      {board?.sources
        .filter((source) => source.source !== 'local' && source.state !== 'ready')
        .map((source) => (
          <p key={source.source} className="cs-banner">
            {SOURCE_LABEL[source.source]}：
            {source.state === 'unconfigured'
              ? '还没有添加机器。点“添加机器”，填入 CodexHost 的地址和访问令牌。'
              : (source.detail ?? '暂不可用')}
          </p>
        ))}
      {error && (
        <p className="cs-banner cs-banner-bad" role="alert">
          {error}
        </p>
      )}
      {!board && !error && <p className="cs-muted">正在读取…</p>}

      {nodes.map((node) => (
        <NodeCard
          key={node.nodeId}
          node={node}
          now={now}
          busy={busy.has(node.nodeId) || node.status === 'probing'}
          onRefresh={() => void run(node.nodeId, () => api.refresh({ nodeId: node.nodeId }))}
          onCancel={() => void api.cancel({ nodeId: node.nodeId })}
          onRename={(name) => run(node.nodeId, () => api.renameNode({ nodeId: node.nodeId, name }))}
          onUpdateToken={(token) =>
            run(node.nodeId, () => api.updateNodeToken({ nodeId: node.nodeId, token }))
          }
          onRemove={() => void run(node.nodeId, () => api.removeNode({ nodeId: node.nodeId }))}
        />
      ))}

      {adding && (
        <AddMachineDialog
          onClose={() => setAdding(false)}
          onAdd={async (input) => {
            const ok = await run('add', () => api.addCodexHost(input))
            if (ok) setAdding(false)
            return ok
          }}
          busy={busy.has('add')}
          error={error}
        />
      )}
    </div>
  )
}

function NodeCard(props: {
  node: ComputeSlotNode
  now: number
  busy: boolean
  onRefresh: () => void
  onCancel: () => void
  onRename: (name: string) => Promise<boolean>
  onUpdateToken: (token: string) => Promise<boolean>
  onRemove: () => void
}): React.ReactElement {
  const { node, now, busy } = props
  const [showHidden, setShowHidden] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const status = busy ? NODE_STATUS.probing : NODE_STATUS[node.status]
  const hidden = node.runtimes.filter(isHiddenByDefault)
  const visible = node.runtimes.filter((runtime) => !isHiddenByDefault(runtime))
  const stale =
    node.observedAt !== null && node.probedAt !== null && node.probedAt - node.observedAt > 120_000

  return (
    <section className="cs-node" aria-label={`${node.name}（${SOURCE_LABEL[node.source]}）`}>
      <header className="cs-node-head">
        <div className="cs-node-title">
          <span className={`cs-badge cs-source-${node.source}`}>{SOURCE_LABEL[node.source]}</span>
          <strong>{node.name}</strong>
          <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
          <span className="cs-muted cs-small">
            {node.endpointSummary}
            {node.sourceVersion ? ` · v${node.sourceVersion}` : ''}
          </span>
        </div>
        <div className="cs-actions">
          <span className="cs-muted cs-small">
            {node.probedAt === null
              ? '未探测'
              : stale
                ? `观测于 ${formatRelative(node.observedAt, now)} · 探测于 ${formatRelative(node.probedAt, now)}`
                : `探测于 ${formatRelative(node.probedAt, now)}`}
          </span>
          {busy ? (
            <button onClick={props.onCancel}>取消</button>
          ) : (
            <button onClick={props.onRefresh}>刷新</button>
          )}
          {node.capabilities.canRename && (
            <button
              onClick={() => {
                const name = window.prompt('新的名称', node.name)?.trim()
                if (name && name !== node.name) void props.onRename(name)
              }}
            >
              重命名
            </button>
          )}
          {node.capabilities.canUpdateAuth && node.status === 'auth-failed' && (
            <button
              onClick={() => {
                const token = window.prompt('粘贴这台电脑新的 CodexHost 访问令牌')?.trim()
                if (token) void props.onUpdateToken(token)
              }}
            >
              更新令牌
            </button>
          )}
          {node.capabilities.canRemove && (
            <button
              onClick={() => {
                if (
                  window.confirm(
                    `从看板移除“${node.name}”？只删除 Studio 里保存的地址和令牌，不会影响那台电脑上的 CodexHost。`,
                  )
                ) {
                  props.onRemove()
                }
              }}
            >
              移除
            </button>
          )}
        </div>
      </header>

      {node.detail && (
        <p className={`cs-node-detail cs-${node.online ? 'warn' : 'bad'}`}>
          {node.detail}
          {node.diagnostics.length > 0 && (
            <button className="cs-link" onClick={() => setShowDiagnostics((value) => !value)}>
              {showDiagnostics ? '收起诊断' : '查看诊断'}
            </button>
          )}
        </p>
      )}
      {showDiagnostics && (
        <ul className="cs-diagnostics">
          {node.diagnostics.map((entry, index) => (
            <li key={index}>
              {entry.step} · {entry.errorCode ?? 'OK'}
              {entry.detail ? ` · ${entry.detail}` : ''}
            </li>
          ))}
        </ul>
      )}
      {node.status === 'not-probed' && !busy && (
        <p className="cs-muted cs-small">还没有探测。点“刷新”查看这台电脑上的 AI 和额度。</p>
      )}

      {visible.map((runtime) => (
        <RuntimeRow key={runtime.runtimeId} runtime={runtime} now={now} />
      ))}
      {hidden.length > 0 && (
        <button className="cs-link" onClick={() => setShowHidden((value) => !value)}>
          {showHidden ? '收起' : `另有 ${hidden.length} 个未安装的 Agent`}
        </button>
      )}
      {showHidden &&
        hidden.map((runtime) => <RuntimeRow key={runtime.runtimeId} runtime={runtime} now={now} />)}
    </section>
  )
}

function RuntimeRow({ runtime, now }: { runtime: ComputeSlotRuntime; now: number }) {
  const status = RUNTIME_STATUS[runtime.status]
  return (
    <div className="cs-runtime">
      <div className="cs-runtime-head">
        <strong>{runtime.name}</strong>
        <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
        <span className="cs-tag">
          {runtime.executionScope === 'studio-direct' ? 'Studio 直用' : '仅经宿主/远端'}
        </span>
        {runtime.version && <span className="cs-muted cs-small">{runtime.version}</span>}
      </div>
      {runtime.isolationNote && <p className="cs-muted cs-small">{runtime.isolationNote}</p>}
      {runtime.detail && <p className="cs-muted cs-small">{runtime.detail}</p>}
      {runtime.accounts.map((account) => (
        <AccountRow key={account.accountId} account={account} now={now} />
      ))}
    </div>
  )
}

function AccountRow({ account, now }: { account: ComputeSlotAccount; now: number }) {
  return (
    <div className="cs-account">
      <div className="cs-account-head">
        <span>{account.displayLabel}</span>
        {account.plan && <span className="cs-tag">{account.plan}</span>}
        {account.balance && (
          <span className="cs-tag">
            余额 {account.balance.amount} {account.balance.currency}
          </span>
        )}
      </div>
      {account.windows.length === 0 ? (
        <p className="cs-muted cs-small">没有额度窗口数据</p>
      ) : (
        <div className="cs-windows">
          {account.windows.map((window) => {
            const tone = usedTone(window.usedPercent)
            const period = PERIOD_LABEL[window.periodType]
            return (
              <div key={window.windowId} className="cs-window">
                <div className="cs-window-label">
                  {window.label}
                  {period && !window.label.includes(period) ? ` · ${period}` : ''}
                </div>
                <div className="cs-bar" aria-hidden="true">
                  <span
                    className={`cs-bar-fill cs-${tone}`}
                    style={{ width: `${Math.min(100, window.usedPercent ?? 0)}%` }}
                  />
                </div>
                <div className="cs-window-meta">
                  <strong className={`cs-${tone}-text`}>
                    {window.usedPercent === null ? '已用 未知' : `已用 ${window.usedPercent}%`}
                  </strong>
                  <span className="cs-muted">{formatReset(window.resetsAt, now)}</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function AddMachineDialog(props: {
  onClose: () => void
  onAdd: (input: { name: string; origin: string; token: string }) => Promise<boolean>
  busy: boolean
  error: string | null
}): React.ReactElement {
  const [name, setName] = useState('')
  const [origin, setOrigin] = useState('http://127.0.0.1:')
  const [token, setToken] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const valid = name.trim().length > 0 && origin.trim().length > 0 && token.trim().length >= 16
  return (
    <div className="cs-overlay" role="dialog" aria-modal="true" aria-label="添加机器">
      <form
        className="cs-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          setSubmitted(true)
          void props.onAdd({ name: name.trim(), origin: origin.trim(), token: token.trim() })
        }}
      >
        <h3>添加机器</h3>
        <div className="cs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="true">
            CodexHost
          </button>
          <button type="button" role="tab" aria-selected="false" disabled title="下一切片提供">
            CCLink
          </button>
          <button type="button" role="tab" aria-selected="false" disabled title="下一切片提供">
            SSH / frp
          </button>
        </div>
        <p className="cs-muted cs-small">
          在那台电脑上运行 <code>codexhost web</code>，从“设置 → 连接设备”复制地址和访问令牌。
          令牌等于那台电脑的控制权：Studio
          只把它存在本机权限收紧的文件里，只用来做只读查询，不会显示或写进日志。 公网地址必须是
          https://。
        </p>
        <label>
          名称
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="书房 Mac"
            maxLength={64}
          />
        </label>
        <label>
          地址
          <input
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
            placeholder="http://192.168.1.20:4310 或 https://xxx.chost.dev"
          />
        </label>
        <label>
          访问令牌
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {submitted && props.error && !props.busy && (
          <p className="cs-banner cs-banner-bad" role="alert">
            {props.error}
          </p>
        )}
        <div className="cs-actions cs-dialog-actions">
          <button type="button" onClick={props.onClose}>
            取消
          </button>
          <button className="cs-primary" type="submit" disabled={!valid || props.busy}>
            {props.busy ? '正在连接…' : '测试并添加'}
          </button>
        </div>
      </form>
    </div>
  )
}
