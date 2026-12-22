import { askCloudAgent } from './CloudProposal'
import { useState, useEffect } from 'react'
import type { CloudMetrics, CloudItem, HistoricalVersion } from '@shared/ipc/cloud-services'

function formatTime(time: string | number, utcDay: boolean) {
  const date = new Date(time)
  return utcDay ? date.toISOString().slice(0, 10) + ' UTC' : date.toLocaleString()
}
function Usage({ metrics, daily }: { metrics: CloudMetrics; daily: boolean }) {
  const { series = [], labels = [] } = metrics
  const [field, choose] = useState(0)
  const [sum, errors] = labels.map((_, i) => series.reduce((n, r) => n + r.values[i], 0))
  const peak = series.reduce(
    (best, r) => (r.values[field] > best.values[field] ? r : best),
    series[0],
  )
  if (!series.length) return <p>所选时段没有可用指标，暂不计算总量。</p>
  return (
    <>
      <div className="cloud-stats">
        {labels.map((label, i) => (
          <button key={label} aria-pressed={field === i} onClick={() => choose(i)}>
            {label}
            <strong>{series.reduce((n, r) => n + r.values[i], 0).toLocaleString()}</strong>
          </button>
        ))}
      </div>
      <p>
        {labels[1] === '错误数' &&
          sum > 0 &&
          '错误率 ' + ((errors / sum) * 100).toFixed(2) + '% · '}
        {labels[field]}峰值 {peak.values[field].toLocaleString()} · {formatTime(peak.time, daily)}
      </p>
      <div className="cloud-chart" role="img" aria-label={labels[field] + '分时趋势'}>
        {series.map(({ time, values }) => (
          <span
            key={time}
            title={formatTime(time, daily) + ' · ' + values[field]}
            style={{ height: (100 * values[field]) / Math.max(1, peak.values[field]) + '%' }}
          />
        ))}
      </div>
      <p>按时间从早到晚排列，只统计平台返回的时段。共享服务显示资源总量。</p>
      <details>
        <summary>查看明细</summary>
        {series.map(({ time, values }) => (
          <div className="cloud-run" key={time}>
            {formatTime(time, daily)} ·{' '}
            {labels.map((label, i) => label + ' ' + values[i]).join(' · ')}
          </div>
        ))}
      </details>
    </>
  )
}
function Logs({ metrics, daily }: { metrics: CloudMetrics; daily: boolean }) {
  const [level, setLevel] = useState('全部')
  const [query, search] = useState('')
  const rows = metrics.logs?.filter(
    (l) =>
      (level === '全部' || l.level === level) &&
      l.text.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <header>
        {['全部', 'INFO', 'WARN', 'ERROR'].map((v) => (
          <button key={v} onClick={() => setLevel(v)} aria-pressed={v === level}>
            {v}
          </button>
        ))}
        <input
          type="search"
          placeholder="筛选日志关键词"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </header>
      {!rows?.length && (
        <p>
          {metrics.logs?.length
            ? '没有匹配的日志'
            : '没有可显示的记录。请检查时段、日志采集和读取权限。'}
        </p>
      )}
      {rows?.map((l, i) => (
        <div key={i} className="cloud-run">
          <small>{formatTime(l.at, daily)}</small> <b data-level={l.level}>{l.level}</b> · {l.text}
        </div>
      ))}
    </>
  )
}

export function CloudInsights({
  root,
  item,
  action,
  rollback,
  blocked,
}: {
  root: string
  item: CloudItem
  action: 'logs' | 'usage' | 'versions'
  rollback: (version: string) => void
  blocked: boolean
}) {
  const [data, set] = useState<{ metrics?: CloudMetrics; versions?: HistoricalVersion[] }>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let current = true
    set(undefined)
    fail('')
    void window.cclinkStudio.cloudServices.workspace(root, { action, id: item.id }).then(
      (result) => {
        if (!current) return
        if (result.ok) {
          const { metrics, versions, items } = result.value
          if (versions && items.find((row) => row.id === item.id)?.last?.traffic !== 100) {
            fail('当前没有唯一的全量版本，请刷新状态后再试')
            return
          }
          set({ metrics, versions })
        } else fail(result.error)
      },
      () => {
        if (current) fail('查询中断，请重新读取')
      },
    )
    return () => {
      current = false
    }
  }, [root, item.id, action, revision])
  const loading = !data && !error
  return (
    <section>
      <header>
        <h2>{action === 'logs' ? '日志' : action === 'usage' ? '用量分析' : '选择回滚版本'}</h2>
        <span className="spacer" />
        <button disabled={loading} onClick={() => refresh((v) => v + 1)}>
          重新读取
        </button>
      </header>
      {error && <div role="alert">{error}</div>}
      {loading && <p role="status">正在查询 Cloudflare…</p>}
      {data?.metrics && (
        <>
          <p>
            {data.metrics.source} · 查询于 {new Date(data.metrics.checked).toLocaleString()}
          </p>
          {action === 'usage' ? (
            <Usage metrics={data.metrics} daily={item.kind !== 'Worker'} />
          ) : (
            <Logs metrics={data.metrics} daily={item.kind === 'D1'} />
          )}
        </>
      )}
      {data?.versions && (
        <>
          <p>只列出此前独占全部流量的版本。回滚会同时恢复该版本的配置，不会恢复存储数据。</p>
          {!data.versions.length && <p>未找到可核对的历史版本。</p>}
          {data.versions.map((v) => (
            <div className="cloud-run" key={v.version}>
              <code>{v.version}</code> · {v.at}{' '}
              <button disabled={blocked} onClick={() => rollback(v.version)}>
                回滚到此版本
              </button>{' '}
              <button
                disabled={blocked}
                onClick={() => askCloudAgent(root, item, { rollback: v.version })}
              >
                请 Agent 提议回滚
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  )
}
