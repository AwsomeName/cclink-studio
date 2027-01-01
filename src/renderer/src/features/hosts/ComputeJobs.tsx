import { useEffect, useState, type ReactNode } from 'react'
import './colab.css'

export type ComputeActions = { busy: boolean; run: (fn: () => Promise<unknown>) => void }
export function useTime(active: boolean) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}
export function elapsed(now: number, start: number) {
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function ComputeMetrics({ values }: { values: Record<string, string | number> }) {
  return (
    <div className="colab-metrics">
      {Object.entries(values).map(([k, v]) => (
        <div key={k} className="hosts-card">
          <small>{k}</small>
          <strong>{v}</strong>
        </div>
      ))}
    </div>
  )
}

interface ComputeJob {
  id: string
  status: string
  script?: string
  startedAt: number
  endedAt?: number
  gpu: string
}

export function ComputeJobs<Job extends ComputeJob>({
  jobs,
  now,
  column,
  value,
  status,
  selected,
  select,
}: {
  jobs: Job[]
  now?: number
  column: string
  value: (job: Job) => ReactNode
  status: (job: Job) => ReactNode
  selected?: string
  select?: (job: Job) => void
}) {
  if (!jobs.length) return <p className="hosts-muted">暂无短任务</p>
  return (
    <table>
      <thead>
        <tr>
          <th>任务 / 开始时间</th>
          <th>脚本</th>
          <th>运行时长</th>
          <th>GPU</th>
          <th>{column}</th>
          <th>状态与释放回执</th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => (
          <tr key={j.id}>
            <td>
              <code title={j.id}>{j.id.slice(0, 15)}</code>
              <br />
              {new Date(j.startedAt).toLocaleString()}
            </td>
            <td className="colab-script">
              {select ? (
                <button
                  type="button"
                  className="hosts-link"
                  aria-pressed={selected === j.id}
                  onClick={() => select(j)}
                >
                  {j.script ?? '—'}
                </button>
              ) : (
                (j.script ?? '—')
              )}
            </td>
            <td>
              {j.endedAt != null
                ? elapsed(j.endedAt, j.startedAt)
                : j.status === 'running' && now != null
                  ? elapsed(now, j.startedAt)
                  : '—'}
            </td>
            <td>{j.gpu}</td>
            <td>{value(j)}</td>
            <td>{status(j)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
