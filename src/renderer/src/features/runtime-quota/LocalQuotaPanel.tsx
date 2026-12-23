import { useEffect, useState } from 'react'
import {
  formatRelative,
  NODE_STATUS,
} from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { localPaygClaudeProvider, popoverSections } from './quota-view'
import { CloseButton } from './RemoteHostPanels'
import { RefreshGlyph, RuntimeCard } from './RuntimeCard'
import { useRuntimeQuotaStore } from './runtime-quota-store'

/** This computer's quota only, including the CodexHost on loopback. */
export function LocalQuotaPanel({
  now,
  refreshing,
  refreshError,
  onRefresh,
  onClose,
}: {
  now: number
  refreshing: boolean
  refreshError: string | null
  onRefresh: () => void
  onClose: () => void
}): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const [showDuplicates, setShowDuplicates] = useState(false)

  useEffect(() => {
    useRuntimeQuotaStore.getState().refreshIfStale('this-machine')
  }, [])

  const sections = popoverSections(board)
  const paygProvider = localPaygClaudeProvider(board)
  const openBoard = (section: 'compute-slots' | 'model-usage') => {
    onClose()
    useAppPageStore.getState().openSettings(section)
  }

  return (
    <>
      <header className="rq-head">
        <strong>
          <span aria-hidden="true" className="rq-local-dot">
            ●
          </span>{' '}
          本机
        </strong>
        <span className="rq-spacer" />
        <button type="button" onClick={onRefresh}>
          <RefreshGlyph spinning={refreshing} /> {refreshing ? '取消' : '刷新'}
        </button>
        <button type="button" onClick={() => openBoard('compute-slots')}>
          完整看板 ↗
        </button>
        <CloseButton onClose={onClose} />
      </header>

      <div className="rq-body-scroll">
        <div className="rq-muted">
          {refreshing
            ? '正在检查本机额度…'
            : sections.local?.observedAt
              ? (sections.hasLocalHost ? '本机直用与宿主' : 'Studio 直用') +
                ' · 更新于 ' +
                formatRelative(sections.local.observedAt, now)
              : sections.local?.probedAt != null
                ? '已检查 · 暂无快照'
                : '未检查'}
        </div>
        {refreshError && (
          <div className="rq-error" role="alert">
            <span>刷新失败：{refreshError}</span>
            <button type="button" onClick={onRefresh} disabled={refreshing}>
              重试
            </button>
          </div>
        )}

        <section className="rq-section">
          {!sections.local ||
          (sections.local.probedAt === null && !sections.localRuntimes.length) ? (
            <p className="rq-muted">{refreshing ? '正在检查本机运行时额度…' : '还没有检查。'}</p>
          ) : (
            sections.localRuntimes.map((runtime) => (
              <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now} />
            ))
          )}
        </section>

        {sections.hosts.map(({ node, unique, duplicates }) => (
          <section key={node.nodeId} className="rq-section">
            <div className="rq-section-title">
              经本机 CodexHost（{node.name}）
              {!node.online && node.probedAt !== null && (
                <span className="rq-bad-text"> · {NODE_STATUS[node.status].label}</span>
              )}
            </div>
            {node.probedAt === null && <p className="rq-muted">还没有检查。</p>}
            {unique.map((runtime) => (
              <RuntimeCard
                key={runtime.runtimeId}
                runtime={runtime}
                now={now}
                offline={!node.online}
              />
            ))}
            {duplicates.length > 0 && (
              <button
                type="button"
                className="rq-toggle"
                aria-expanded={showDuplicates}
                onClick={() => setShowDuplicates((value) => !value)}
              >
                {showDuplicates
                  ? '收起同机运行时 ▾'
                  : `另有 ${duplicates.length} 个同机运行时（${duplicates.map((item) => item.name).join('、')}，已在上文显示）▸`}
              </button>
            )}
            {showDuplicates &&
              duplicates.map((runtime) => (
                <RuntimeCard
                  key={runtime.runtimeId}
                  runtime={runtime}
                  now={now}
                  offline={!node.online}
                />
              ))}
          </section>
        ))}
      </div>
      <footer className="rq-foot">
        <span className="rq-muted rq-foot-payg">
          {`内置 Claude 走按量 API${paygProvider ? `（${paygProvider}）· ` : ' · '}`}
          <button type="button" className="rq-link" onClick={() => openBoard('model-usage')}>
            按量 Token 统计 ↗
          </button>
        </span>
        <span className="rq-muted">仅观测快照 · 非计费依据</span>
      </footer>
    </>
  )
}
