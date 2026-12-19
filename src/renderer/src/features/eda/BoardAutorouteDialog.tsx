import { useState, useEffect } from 'react'
import { copperLayers } from '@shared/eda/kicad-pcb-connectivity'
import type { Point } from '@shared/eda/kicad-schematic'
import type { KicadBoard } from '@shared/eda/kicad-pcb'
import type { AutorouteOptions } from '@shared/eda/kicad-specctra'
import type { AutorouteStatus } from '@shared/ipc/eda'
import { ExternalToolCard } from '../../components/external-tools/ExternalToolCard'

export function BoardAutorouteDialog({
  board,
  path,
  revision,
  selection,
  review,
  unrouted,
  showUnrouted,
  locate,
  close,
}: {
  board: KicadBoard
  path: string
  revision: number
  selection: string[]
  review: boolean
  unrouted?: Map<string, Point> | null
  showUnrouted: boolean
  locate: (point: Point) => void
  close: () => void
}) {
  const copper = copperLayers(board)
  const [scope, setScope] = useState<AutorouteOptions['scope']>('all')
  const [keep, setKeep] = useState(true),
    [layers, setLayers] = useState(copper)
  const [parts, setParts] = useState(selection),
    [nets, setNets] = useState([
      ...new Set(board.tracks.filter((t) => selection.includes(t.uuid)).map((t) => t.net)),
    ])
  const [ready, setReady] = useState(false),
    [error, fail] = useState(''),
    [starting, setStarting] = useState(false)
  const [job, setJob] = useState<AutorouteStatus>({ phase: 'idle', message: '' })
  const [runGeneration, setRunGeneration] = useState(0)
  const api = window.cclinkStudio.eda
  useEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const s = await api.autorouteStatus(path)
        if (alive) {
          setJob(s)
          if (s.phase === 'running' || s.phase === 'checking')
            timer = setTimeout(() => void poll(), 300)
        }
      } catch (e) {
        if (alive) fail(String(e))
      }
    }
    void poll()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [api, path, runGeneration])
  const busy = starting || job.phase === 'running' || job.phase === 'checking'
  const chosen = scope === 'nets' ? nets : parts
  const start = async () => {
    setStarting(true)
    fail('')
    try {
      setJob(
        await api.autorouteStart(path, revision, {
          scope,
          selection: scope === 'all' ? [] : chosen,
          keep,
          layers,
        }),
      )
      setRunGeneration((g) => g + 1)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      setStarting(false)
    }
  }
  const drc = job.drc
  const findings =
    drc?.status === 'ok' ? [...drc.violations, ...drc.unconnected, ...(drc.parity ?? [])] : []

  return (
    <section
      role="dialog"
      aria-label="自动布线"
      className="sch-inspector pcb-auto-dialog"
      data-testid="board-autoroute-dialog"
    >
      <h4>
        自动布线{' '}
        <button type="button" aria-label="关闭自动布线面板" onClick={close}>
          ×
        </button>
      </h4>
      <ExternalToolCard toolId="freerouting" onStatus={(s) => setReady(s.state === 'ready')} />
      <fieldset disabled={busy}>
        <legend>布线范围</legend>
        {(
          [
            ['all', '全部未布网络'],
            ['nets', '选中的网络'],
            ['footprints', '选中的器件之间'],
          ] as const
        ).map(([value, label]) => (
          <label key={value}>
            <input
              type="radio"
              name="autoroute-scope"
              checked={scope === value}
              onChange={() => setScope(value)}
            />{' '}
            {label}
          </label>
        ))}
        {scope !== 'all' && (
          <select
            multiple
            aria-label="布线目标"
            value={chosen}
            onChange={(e) =>
              (scope === 'nets' ? setNets : setParts)(
                Array.from(e.target.selectedOptions, (o) => o.value),
              )
            }
          >
            {scope === 'nets'
              ? board.nets.filter(Boolean).map((n) => <option key={n}>{n}</option>)
              : board.footprints.map((f) => (
                  <option key={f.uuid} value={f.uuid}>
                    {f.reference}
                  </option>
                ))}
          </select>
        )}
        <label>
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          保留已有走线
        </label>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>可用铜层</legend>
        {copper.map((l) => (
          <label key={l}>
            <input
              type="checkbox"
              checked={layers.includes(l)}
              onChange={(e) =>
                setLayers(e.target.checked ? [...layers, l] : layers.filter((v) => v !== l))
              }
            />
            {l}
          </label>
        ))}
      </fieldset>
      <div role="status" data-testid="autoroute-progress">
        {error || job.message}
      </div>
      {job.initial !== undefined && job.remaining !== undefined && (
        <div>
          {job.initial > 0 && (
            <progress
              aria-label="布线进度"
              max={job.initial}
              value={Math.max(0, job.initial - job.remaining)}
            />
          )}
          FreeRouting 布通率{' '}
          {job.initial ? Math.max(0, 100 * (1 - job.remaining / job.initial)).toFixed(1) : '100'}% ·
          剩余 {job.remaining} 个连接
        </div>
      )}
      {job.engineViolations !== undefined && <div>引擎报告违规 {job.engineViolations}</div>}
      {drc && (
        <div data-testid="autoroute-drc">
          KiCad DRC ·{' '}
          {drc.status === 'ok'
            ? `${findings.filter((v) => v.severity === 'error').length} 错误 · ${findings.filter((v) => v.severity === 'warning').length} 警告 · 未连接 ${drc.unconnected.length} · 间距违规 ${drc.violations.filter((v) => v.type === 'clearance').length}`
            : drc.status === 'failed'
              ? drc.message
              : 'KiCad 不可用'}
          {job.revision !== revision ? '（运行时版本的结果）' : ''}
          {findings.length > 0 && (
            <details>
              <summary>查看 KiCad 检查详情（{findings.length}）</summary>
              <ul>
                {findings.map((v, i) => (
                  <li key={i}>
                    {v.type} · {v.description}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {review && !!unrouted?.size && (
        <details open={showUnrouted || undefined}>
          <summary>全板未布通网络（{unrouted.size}）</summary>
          <div className="pcb-auto-nets">
            {[...unrouted].map(([net, at]) => (
              <button key={net} type="button" onClick={() => locate(at)}>
                {net}
              </button>
            ))}
          </div>
        </details>
      )}
      <button
        type="button"
        disabled={
          !ready ||
          busy ||
          review ||
          !layers.length ||
          (scope === 'footprints' ? parts.length < 2 : scope === 'nets' && !nets.length)
        }
        onClick={() => void start()}
      >
        开始自动布线
      </button>
      {job.phase === 'running' && (
        <button
          type="button"
          onClick={() => void api.autorouteCancel(path).then(setJob, (e) => fail(String(e)))}
        >
          取消布线
        </button>
      )}
    </section>
  )
}
