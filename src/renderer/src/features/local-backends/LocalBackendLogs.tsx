import { useState, useEffect, useRef } from 'react'
import type { LocalSnapshot } from '@shared/ipc/local-backends'
import { request } from './local-backend-store'
export function LocalBackendLogs({
  root,
  id,
  ask,
  tail = false,
}: {
  root: string
  id: string
  ask: () => void
  tail?: boolean
}) {
  const [stream, select] = useState<'all' | 'out' | 'err'>(tail ? 'err' : 'all')
  const [runId, choose] = useState('')
  const [query, search] = useState('')
  const [follow, track] = useState(!tail)
  const [data, set] = useState<LocalSnapshot>()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const r = await request(root, {
          action: 'logs',
          id,
          stream,
          query,
          runId: runId || undefined,
          lines: tail ? 50 : 500,
        })
        if (live) set(r)
      } catch (e) {
        if (live) set({ items: [], notice: (e as Error).message })
      }
      if (live && follow && !runId) timer = setTimeout(load, 1200)
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [root, id, stream, runId, query, follow, tail])
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [follow, data])
  return (
    <section className="local-logs">
      <h3>{tail ? '最近错误 · 最后 50 行' : '实时与历史日志'}</h3>
      {!tail && (
        <>
          <div className="local-controls">
            {(['all', 'out', 'err'] as const).map((s, i) => (
              <button key={s} aria-pressed={s === stream} onClick={() => select(s)}>
                {['全部', '标准输出', '错误'][i]}
              </button>
            ))}
            <input
              placeholder="筛选关键词"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <label className="local-toggle">
              <input
                type="checkbox"
                checked={follow}
                disabled={!!runId}
                onChange={(e) => track(e.target.checked)}
              />
              跟随
            </label>
          </div>
          <div className="local-controls">
            <select
              aria-label="最近 5 次运行"
              value={runId}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">最近一次运行</option>
              {data?.runs?.map((r) => (
                <option key={r.id} value={r.id}>
                  {new Date(r.at).toLocaleString()}
                </option>
              ))}
            </select>
            <button onClick={ask}>交给助手分析</button>
          </div>
        </>
      )}
      <div className="local-terminal" ref={box}>
        {data?.logs?.length
          ? data.logs.map((line, i) => (
              <div key={i} data-stream={line.stream}>
                <time>{line.at ? new Date(line.at).toLocaleTimeString() : '历史'}</time>
                <b>{line.stream === 'err' ? 'stderr' : 'stdout'}</b>
                <span>{line.text}</span>
              </div>
            ))
          : data?.notice || '暂无匹配日志'}
      </div>
      <small>
        时间为 Studio
        收到时间，历史文件按输出流分段。脱敏不保证完整，邮件地址、订单号等业务数据可能仍会显示。
      </small>
    </section>
  )
}
