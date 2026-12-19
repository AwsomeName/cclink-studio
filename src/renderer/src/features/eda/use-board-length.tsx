import { useMemo, useState } from 'react'
import { copperGroupMembership } from '@shared/eda/kicad-pcb-edit'
import { measureLengths } from '@shared/eda/kicad-length'
import { meander } from '@shared/eda/kicad-pns-tuning'
import { PnsRouter } from '@shared/eda/kicad-pns'
import type { KicadBoard, PcbTrack } from '@shared/eda/kicad-pcb'
import { otherPolarity, type BoardRules } from '@shared/eda/kicad-rules'
import type { Point } from '@shared/eda/kicad-schematic'
import type { KicadRequestOp } from '@shared/ipc/eda'

export function useBoardLength(
  filePath: string,
  board: KicadBoard | null,
  rules: BoardRules | null,
  edit: (ops: KicadRequestOp[]) => Promise<void>,
  notify: (s: string) => void,
) {
  const targetKey = (net: string) => filePath + '\0' + net
  const [open, setOpen] = useState(false)
  const [overrides, setOverrides] = useState<Record<string, number>>({})
  const [draft, setDraft] = useState<{ source: KicadBoard; track: PcbTrack; cursor: Point } | null>(
    null,
  )
  const active = !!draft && draft.source === board
  const rows = useMemo(
    () => (board && rules && (open || active) ? measureLengths(board, rules) : null),
    [board, rules, open, active],
  )
  const router = useMemo(
    () => (active && board && rules ? new PnsRouter(board, rules) : null),
    [active, board, rules],
  )
  const row = active && rows ? rows.get(draft.track.net) : null
  const target = row ? (overrides[targetKey(row.net)] ?? row.target) : null
  const compute = (cursor: Point) => {
    if (!board || !rules || !draft || !row || !router) throw new Error('原走线已变化，请重新选择')
    return meander(board, rules, draft.track, cursor, row.total, target, router)
  }
  let result = null,
    problem = ''
  if (active) {
    try {
      result = compute(draft.cursor)
    } catch (e) {
      problem = (e as Error).message
    }
  }
  const grouped = new Map<string, string[]>()
  for (const r of rows?.values() ?? []) {
    const mate = otherPolarity(r.net)
    const group = mate && rows?.has(mate) ? [r.net, mate].sort().join(' / ') : r.group
    const existing = grouped.get(group)
    if (existing) existing.push(r.net)
    else grouped.set(group, [r.net])
  }
  return {
    active,
    toggle: () => setOpen((v) => !v),
    cancel: () => setDraft(null),
    start(track?: PcbTrack) {
      setOpen(true)
      if (!track || !board) {
        notify('先选择要调长度的直线段')
        return
      }
      if (copperGroupMembership(board).locked(track.uuid)) {
        notify('走线所在组已锁定')
        return
      }
      setDraft({
        track,
        source: board,
        cursor: { x: (track.start.x + track.end.x) / 2, y: (track.start.y + track.end.y) / 2 },
      })
    },
    move(p: Point) {
      if (active) setDraft({ ...draft, cursor: p })
    },
    drop(p: Point) {
      if (!active) return false
      try {
        const r = compute(p)
        if (Math.abs(r.total - row!.total) > 0.000001) void edit([r.op])
        setDraft(null)
      } catch (e) {
        notify((e as Error).message)
      }
      return true
    },
    hint: active
      ? `调长度 ${draft.track.net} · 当前 ${(result?.total ?? row?.total ?? 0).toFixed(3)} mm · 目标 ${target?.toFixed(3) ?? '未设'} mm · 允许范围 ${row?.min ?? '—'} 至 ${row?.max ?? '—'} mm · ${problem || '点击落位，Esc 取消'}`
      : null,
    overlay: active && result && (
      <polyline
        data-testid="board-meander-preview"
        pointerEvents="none"
        points={result.points.map((p) => p.x + ',' + p.y).join(' ')}
        fill="none"
        stroke="#ffbc48"
        strokeWidth={draft.track.width}
      />
    ),
    panel: (locate: (p: Point, net: string) => void) =>
      open &&
      rows && (
        <section data-testid="board-length-panel">
          <h4>
            长度 <small>mm</small>
          </h4>
          {[...grouped].map(([group, nets]) => (
            <div key={group}>
              <strong>{group}</strong>
              <table className="pcb-length-table">
                <thead>
                  <tr>
                    <th>网络</th>
                    <th>长度</th>
                    <th>目标</th>
                    <th>偏差</th>
                  </tr>
                </thead>
                <tbody>
                  {nets.sort().map((net) => {
                    const r = rows.get(net)!,
                      t = overrides[targetKey(net)] ?? r.target,
                      off = t === null ? null : r.total - t
                    const out =
                      overrides[targetKey(net)] !== undefined
                        ? Math.abs(off ?? 0) > 0.001
                        : r.total < (r.min ?? -Infinity) || r.total > (r.max ?? Infinity)
                    return (
                      <tr
                        key={net}
                        style={{
                          color: out ? 'var(--vscode-errorForeground, #eb706a)' : undefined,
                        }}
                        title={`${r.source ?? '网络'} · 走线 ${r.trace.toFixed(3)} / 过孔 ${r.via.toFixed(3)} / 封装内 ${r.die.toFixed(3)} mm`}
                        onClick={() => r.at && locate(r.at, net)}
                      >
                        <td>
                          <button className="pcb-length-locate" type="button">
                            {net}
                          </button>
                        </td>
                        <td>{r.total.toFixed(3)}</td>
                        <td>
                          <input
                            aria-label={net + ' 临时长度目标'}
                            type="number"
                            min="0"
                            step="0.01"
                            key={String(r.target)}
                            defaultValue={t ?? ''}
                            placeholder="—"
                            onClick={(e) => e.stopPropagation()}
                            onBlur={(e) => {
                              const val = e.target.value
                              setOverrides((prev) => {
                                const next = { ...prev }
                                if (val && Number.isFinite(Number(val)) && Number(val) > 0)
                                  next[targetKey(net)] = Number(val)
                                else delete next[targetKey(net)]
                                return next
                              })
                            }}
                          />
                        </td>
                        <td>{off === null ? '—' : off.toFixed(3)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </section>
      ),
  }
}
