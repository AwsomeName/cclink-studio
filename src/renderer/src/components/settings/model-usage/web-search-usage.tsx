import { useState } from 'react'
import {
  DEFAULT_SEARCH_ORDER,
  SEARCH_IDS,
  SEARCH_NAMES,
  WEB_SEARCH_PRICE_PER_CALL_USD,
  WEB_SEARCH_SOURCE_LABELS,
  type WebSearchSource,
} from '@shared/web-search/web-search-types'

import { countingNote, useWebSearchStatus, useWebSearchUsage } from '../use-web-search-usage'

const usd = (calls: number) => '$' + (calls * WEB_SEARCH_PRICE_PER_CALL_USD).toFixed(2)

/** Monthly Studio Search/Fetch counts recorded by the main-process web search service. */
export function WebSearchUsageSection({
  onOpenSettings,
}: {
  onOpenSettings: () => void
}): React.ReactElement | null {
  const { status, failed, refresh } = useWebSearchStatus()
  const [cross, setCross] = useState(true)
  const [selected, setMonth] = useState<string>()
  const month = selected ?? status?.usage.month
  const { data, failed: historyFailed, retry } = useWebSearchUsage(status, month)
  const { usage, total: billable, providers, limit, percent } = data ?? {}
  const ds = providers?.deepseek

  const providerRows = providers
    ? SEARCH_IDS.flatMap((id) => (providers[id] ? ([[id, providers[id]]] as const) : []))
    : []
  const sources = Object.entries(usage?.bySource ?? {}) as Array<
    [WebSearchSource, { search: number; fetch: number }]
  >
  return (
    <section
      id="web-search-usage-section"
      tabIndex={-1}
      className="mu-card web-search-usage"
      aria-label="联网搜索用量"
    >
      <div className="mu-card-head">
        <div>
          <h3>联网搜索</h3>
          <p className="mu-note">
            独立按自然月统计搜索与网页读取计次（不受上方模型自动记录或导出影响）
          </p>
        </div>
        <div className="mu-actions">
          <input
            type="month"
            value={month ?? ''}
            aria-label="联网搜索月份"
            max={status?.usage.month}
            disabled={!status}
            onChange={(event) => {
              const value = event.target.value
              if (!event.target.validity.rangeOverflow)
                setMonth(value && value !== status?.usage.month ? value : undefined)
            }}
          />
          <button type="button" onClick={onOpenSettings}>
            设置上限
          </button>
        </div>
      </div>
      <div className="mu-card-body">
        {failed || historyFailed ? (
          <p role="alert" className="mu-warning">
            用量读取失败{' '}
            <button type="button" onClick={failed ? refresh : retry}>
              重试
            </button>
          </p>
        ) : !status || !data || !providers || !usage ? (
          <p role="status">正在读取用量…</p>
        ) : month !== status.usage.month && !billable && !usage.failed ? (
          <p className="mu-note">所选月份暂无联网搜索用量记录。</p>
        ) : !status.enabled && !billable && !usage.failed ? (
          <p className="mu-note">联网搜索未启用。启用后这里按服务显示搜索与网页读取用量。</p>
        ) : (
          <>
            <div className="mu-metrics mu-kpi-grid web-search-metrics">
              <div className="mu-kpi-card">
                <div className="mu-kpi-head">
                  <span>搜索</span>
                </div>
                <strong>{(usage?.search ?? 0).toLocaleString()}</strong>
              </div>
              <div className="mu-kpi-card">
                <div className="mu-kpi-head">
                  <span>读取网页</span>
                </div>
                <strong>{(usage?.fetch ?? 0).toLocaleString()}</strong>
              </div>
              <div className="mu-kpi-card">
                <div className="mu-kpi-head">
                  <span>失败或无结果</span>
                </div>
                <strong>{(usage?.failed ?? 0).toLocaleString()}</strong>
              </div>
              <div className="mu-kpi-card">
                <div className="mu-kpi-head">
                  <span>DeepSeek 估算费用</span>
                </div>
                <strong>{usd((ds?.search ?? 0) + (ds?.fetch ?? 0))}</strong>
              </div>
            </div>
            {percent != null && limit != null && (
              <>
                <div
                  className={`web-search-bar${data.remaining === 0 ? ' is-full' : ''}`}
                  aria-hidden="true"
                >
                  <i style={{ width: `${percent}%` }} />
                </div>
                <p className="mu-note">
                  本月 {data.total.toLocaleString()} / {limit.toLocaleString()} 次上限。
                </p>
              </>
            )}
            <p className="mu-note">{countingNote}费用以各家账单为准。</p>
            {providerRows.length > 0 && (
              <div className="mu-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>服务</th>
                      <th>搜索</th>
                      <th>读取</th>
                      <th>失败或空结果</th>
                      <th>返回积分</th>
                    </tr>
                  </thead>
                  <tbody>
                    {providerRows.map(([id, row]) => (
                      <tr key={id}>
                        <td>{SEARCH_NAMES[id]}</td>
                        <td>{row.search}</td>
                        <td>{row.fetch}</td>
                        <td>{row.failed}</td>
                        <td>{row.credits ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {sources.length > 0 && (
              <>
                <div className="mu-actions ws-usage-switch">
                  <button type="button" aria-pressed={cross} onClick={() => setCross(true)}>
                    交叉明细
                  </button>
                  <button type="button" aria-pressed={!cross} onClick={() => setCross(false)}>
                    仅按来源汇总
                  </button>
                </div>
                <p className="mu-note">
                  来源统计按实际发出的请求计次，包含 DeepSeek 未计费的失败与空结果。
                  {cross && '各列为搜索 / 读取次数，历史未分渠道的记录单列。'}
                </p>
                <div className="mu-table-wrap">
                  <table aria-label="联网搜索来源用量">
                    <thead>
                      <tr>
                        <th>来源</th>
                        {cross && (
                          <>
                            {DEFAULT_SEARCH_ORDER.map((id) => (
                              <th key={id} className={id === 'deepseek' ? 'ws-paid' : undefined}>
                                {SEARCH_NAMES[id]}
                                {id === 'deepseek' ? ' · 按量付费' : ''}
                              </th>
                            ))}
                            <th>历史未分渠道</th>
                          </>
                        )}
                        <th>搜索</th>
                        <th>读取</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sources.map(([source, row]) => {
                        const pairs = usage.bySourceAndProvider?.[source]
                        const unknown = (kind: 'search' | 'fetch') =>
                          Math.max(
                            0,
                            row[kind] -
                              SEARCH_IDS.reduce((sum, id) => sum + (pairs?.[id]?.[kind] ?? 0), 0),
                          )
                        return (
                          <tr key={source}>
                            <td>{WEB_SEARCH_SOURCE_LABELS[source] ?? source}</td>
                            {cross && (
                              <>
                                {DEFAULT_SEARCH_ORDER.map((id) => (
                                  <td
                                    key={id}
                                    className={id === 'deepseek' ? 'ws-paid' : undefined}
                                  >
                                    {pairs?.[id] ? `${pairs[id].search} / ${pairs[id].fetch}` : '—'}
                                  </td>
                                ))}
                                <td>
                                  {unknown('search')} / {unknown('fetch')}
                                </td>
                              </>
                            )}
                            <td>{row.search}</td>
                            <td>{row.fetch}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  )
}
