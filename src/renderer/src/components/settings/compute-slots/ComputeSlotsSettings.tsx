import { useEffect, useMemo, useState } from 'react'
import type {
  ComputeSlotAccount,
  ComputeSlotNode,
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
import {
  shouldOfferLocalImport,
  useRuntimeQuotaStore,
} from '../../../features/runtime-quota/runtime-quota-store'
import { useAppPageStore } from '../../../stores/app-page-store'
import {
  claudeSubscriptionHint,
  formatQuotaWindowLabel,
  isPayAsYouGoRuntime,
  isStudioDirectPaygClaude,
} from '../../../features/runtime-quota/quota-view'
import { LocalCodexHostImportDialog } from '../../../features/runtime-quota/LocalCodexHostImportDialog'
import {
  CodexHostConnectionDialog,
  RemoveMachineDialog,
  type CodexHostDialogMode,
} from './CodexHostConnectionDialog'
import '../../../features/runtime-quota/runtime-quota.css'
import './compute-slots.css'

type Filter = 'all' | ComputeSlotSource

/**
 * 设置 → AI 与服务 → 运行时额度 (one row per 算力位): read-only, on-demand view of every machine's
 * agents and quotas. Reads the shared quota mirror, so the status bar and this page show one
 * snapshot; leaving the page does not cancel a refresh started elsewhere.
 */
export function ComputeSlotsSettings({
  onOpenModelUsage,
  onManageHosts,
}: { onOpenModelUsage?: () => void; onManageHosts?: () => void } = {}): React.ReactElement {
  const api = window.cclinkStudio.computeSlots
  const board = useRuntimeQuotaStore((s) => s.board)
  const error = useRuntimeQuotaStore((s) => s.error)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const dismissed = useRuntimeQuotaStore((s) => s.dismissedOrigins)
  const store = useRuntimeQuotaStore.getState
  const run = useRuntimeQuotaStore((s) => s.run)
  const [filter, setFilter] = useState<Filter>('all')
  const [connecting, setConnecting] = useState<CodexHostDialogMode | null>(null)
  const [removing, setRemoving] = useState<ComputeSlotNode | null>(null)
  const [importing, setImporting] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    void store()
      .load()
      .then(() => store().refreshIfStale('all'))
    void store().discoverLocal()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [store])

  const refreshAll = () => store().refreshAll()
  const openHosts =
    onManageHosts ?? (() => useAppPageStore.getState().openSettings('remote-devices'))
  const offer = shouldOfferLocalImport(candidate, dismissed) ? candidate : null
  const claudeHint = claudeSubscriptionHint(board, candidate)
  const summary = useMemo(() => boardSummary(board?.nodes ?? []), [board])
  const nodes = (board?.nodes ?? []).filter((node) => filter === 'all' || node.source === filter)
  const refreshingAll = busy.has('*')

  return (
    <div className="compute-slots">
      <div className="cs-header">
        <div>
          <h2>运行时额度</h2>
          <p className="cs-muted">
            每台电脑上的每个 AI 是一个算力位（例如“Codex ·
            本机”）。这里看各算力位是什么账号、额度用了多少。只在你刷新时探测，只读，不派活；数据是观测快照，不作授权或计费依据。
          </p>
        </div>
        <div className="cs-actions">
          {onOpenModelUsage && (
            <button onClick={onOpenModelUsage} title="Studio 自己发起的调用的 Token 明细">
              查看历史 Token 用量 ↗
            </button>
          )}
          {onManageHosts && (
            <button onClick={onManageHosts} title="设置 → 远程设备与主机">
              管理远程主机 ↗
            </button>
          )}
          {refreshingAll ? (
            <button onClick={() => store().cancel()}>取消刷新</button>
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

      {board && !board.nodes.some((node) => node.source === 'codexhost' && !node.thisMachine) && (
        <p className="cs-banner">
          还没有接入其他电脑的 CodexHost 主机。{' '}
          {onManageHosts && (
            <button className="cs-link" onClick={onManageHosts}>
              去远程设备与主机添加 ↗
            </button>
          )}
        </p>
      )}
      {board?.sources
        .filter(
          (source) =>
            source.source !== 'local' &&
            source.state !== 'ready' &&
            source.state !== 'unconfigured',
        )
        .map((source) => (
          <p key={source.source} className="cs-banner">
            {SOURCE_LABEL[source.source]}：{source.detail ?? '暂不可用'}
          </p>
        ))}
      {offer && (
        <p className="cs-banner">
          检测到本机 CodexHost（{new URL(offer.origin).host}
          {offer.version ? ` · v${offer.version}` : ''}），接入后可查看本机 Claude 订阅等额度。{' '}
          <button className="cs-primary" onClick={() => setImporting(true)}>
            一键接入
          </button>{' '}
          <button onClick={() => store().dismissLocal(offer.origin)}>暂不提示</button>
        </p>
      )}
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
          claudeHint={node.source === 'local' ? claudeHint.text : null}
          onOpenModelUsage={onOpenModelUsage}
          onOpenGuide={node.source === 'local' && claudeHint.action === 'guide' ? openHosts : null}
          onImportLocal={
            (
              node.source === 'local'
                ? claudeHint.action === 'import'
                : node.status === 'auth-failed' && candidate?.existingNodeId === node.nodeId
            )
              ? () => setImporting(true)
              : null
          }
          busy={busy.has(node.nodeId) || node.status === 'probing'}
          onRefresh={() => void run(node.nodeId, () => api.refresh({ nodeId: node.nodeId }))}
          onCancel={() => store().cancel(node.nodeId)}
          onRename={(name) => run(node.nodeId, () => api.renameNode({ nodeId: node.nodeId, name }))}
          onUpdateConnection={() =>
            setConnecting({
              kind: 'update',
              nodeId: node.nodeId,
              name: node.name,
              host: node.endpointSummary.split(' · ')[0],
            })
          }
          onRemove={() => setRemoving(node)}
        />
      ))}

      {connecting && (
        <CodexHostConnectionDialog
          mode={connecting}
          localCandidate={candidate}
          onUseLocalImport={() => {
            setConnecting(null)
            setImporting(true)
          }}
          onSaved={(next) => useRuntimeQuotaStore.setState({ board: next, error: null })}
          onClose={() => setConnecting(null)}
        />
      )}
      {removing && (
        <RemoveMachineDialog
          name={removing.name}
          busy={busy.has(removing.nodeId)}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const nodeId = removing.nodeId
            void run(nodeId, () => api.removeNode({ nodeId })).then((ok) => {
              if (!ok) return
              setRemoving(null)
              // A removed local CodexHost can be imported again: look for it afresh.
              void store().discoverLocal()
            })
          }}
        />
      )}
      {importing && candidate && (
        <LocalCodexHostImportDialog
          candidate={candidate}
          busy={busy.has('import')}
          error={error}
          onClose={() => setImporting(false)}
          onConfirm={() => {
            void store()
              .importLocal(candidate.origin)
              .then((ok) => ok && setImporting(false))
          }}
        />
      )}
    </div>
  )
}

function NodeCard(props: {
  node: ComputeSlotNode
  now: number
  claudeHint: string | null
  onOpenModelUsage?: () => void
  onOpenGuide: (() => void) | null
  onImportLocal: (() => void) | null
  busy: boolean
  onRefresh: () => void
  onCancel: () => void
  onRename: (name: string) => Promise<boolean>
  onUpdateConnection: () => void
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
          {node.thisMachine &&
            node.source === 'codexhost' &&
            node.status === 'auth-failed' &&
            props.onImportLocal && <button onClick={props.onImportLocal}>重新读取本机令牌</button>}
          {node.capabilities.canUpdateAuth && !node.thisMachine && (
            <button
              className={
                node.status === 'auth-failed' || node.status === 'unreachable'
                  ? 'cs-primary'
                  : undefined
              }
              onClick={props.onUpdateConnection}
            >
              更新连接
            </button>
          )}
          {node.capabilities.canRemove && <button onClick={props.onRemove}>移除</button>}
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
        <RuntimeRow
          key={runtime.runtimeId}
          source={node.source}
          runtime={runtime}
          now={now}
          onOpenModelUsage={props.onOpenModelUsage}
        >
          {runtime.runtimeId === 'claude-code' && props.claudeHint && (
            <p className="cs-muted cs-small">
              {props.claudeHint}
              {node.source === 'local' && props.onImportLocal && (
                <>
                  {' '}
                  <button className="cs-link" onClick={props.onImportLocal}>
                    接入本机 CodexHost
                  </button>
                </>
              )}
              {node.source === 'local' && props.onOpenGuide && (
                <>
                  {' '}
                  <button type="button" className="cs-link" onClick={props.onOpenGuide}>
                    接入指引 ↗
                  </button>
                </>
              )}
            </p>
          )}
        </RuntimeRow>
      ))}
      {hidden.length > 0 && (
        <button className="cs-link" onClick={() => setShowHidden((value) => !value)}>
          {showHidden ? '收起' : `另有 ${hidden.length} 个未安装的 Agent`}
        </button>
      )}
      {showHidden &&
        hidden.map((runtime) => (
          <RuntimeRow
            key={runtime.runtimeId}
            source={node.source}
            runtime={runtime}
            now={now}
            onOpenModelUsage={props.onOpenModelUsage}
          />
        ))}
    </section>
  )
}

function RuntimeRow({
  source,
  runtime,
  now,
  onOpenModelUsage,
  children,
}: {
  source: ComputeSlotSource
  runtime: ComputeSlotRuntime
  now: number
  onOpenModelUsage?: () => void
  children?: React.ReactNode
}) {
  const directPaygClaude = isStudioDirectPaygClaude(runtime, source)
  const payg = directPaygClaude || isPayAsYouGoRuntime(runtime)
  const status = directPaygClaude
    ? isPayAsYouGoRuntime(runtime)
      ? { label: '按量计费', tone: 'muted' as const }
      : { label: '未配置 Key', tone: 'muted' as const }
    : payg && runtime.status === 'quota-unknown'
      ? { label: '按量计费', tone: 'muted' as const }
      : RUNTIME_STATUS[runtime.status]
  return (
    <div className="cs-runtime">
      <div className="cs-runtime-head">
        <strong>{runtime.name}</strong>
        <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
        <span className="cs-tag">
          {directPaygClaude
            ? 'Studio 直用 · 按量，见模型用量'
            : runtime.executionScope === 'studio-direct'
              ? 'Studio 直用'
              : '仅经宿主/远端'}
        </span>
        {directPaygClaude && onOpenModelUsage && (
          <button type="button" className="cs-link" onClick={onOpenModelUsage}>
            打开模型用量 ↗
          </button>
        )}
        {runtime.version && <span className="cs-muted cs-small">{runtime.version}</span>}
      </div>
      {runtime.isolationNote && <p className="cs-muted cs-small">{runtime.isolationNote}</p>}
      {runtime.detail && <p className="cs-muted cs-small">{runtime.detail}</p>}
      {runtime.accounts.map((account) => (
        <AccountRow key={account.accountId} account={account} now={now} />
      ))}
      {children}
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
        account.authState === 'api-key' ? null : (
          <p className="cs-muted cs-small">没有额度窗口数据</p>
        )
      ) : (
        <div className="cs-windows">
          {account.windows.map((window) => {
            const tone = usedTone(window.usedPercent)
            const period = PERIOD_LABEL[window.periodType]
            const heading = formatQuotaWindowLabel(window)
            const reset = formatReset(window.resetsAt, now, window.usedPercent)
            return (
              <div key={window.windowId} className="cs-window">
                <div className="cs-window-label" title={heading.title ?? undefined}>
                  {heading.label}
                  {period && !heading.label.includes(period) ? ` · ${period}` : ''}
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
                  {reset && <span className="cs-muted">{reset}</span>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
