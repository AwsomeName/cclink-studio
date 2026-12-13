import { useState, useMemo } from 'react'
import type { KicadBoard } from '@shared/eda/kicad-pcb'
import type { Point } from '@shared/eda/kicad-schematic'
import { pairPort, planPair, type PairInput, type PairLeg } from '@shared/eda/kicad-pns-tuning'
import { insidePad, type PlacedPad } from '@shared/eda/kicad-pcb-connectivity'
import type { BoardRules } from '@shared/eda/kicad-rules'
import type { PnsRouter, RoutingMode } from '@shared/eda/kicad-pns'
import type { KicadRequestOp } from '@shared/ipc/eda'

export function usePairRouting(
  board: KicadBoard | null,
  rules: BoardRules | null,
  router: PnsRouter | null,
  pads: PlacedPad[],
  mode: RoutingMode,
  edit: (ops: KicadRequestOp[]) => Promise<void>,
  notify: (s: string) => void,
) {
  const [state, set] = useState<{
    input: PairInput
    source: KicadBoard
    layer: string
    first: string
  } | null>(null)
  const [cursor, move] = useState<Point | null>(null)
  const current = state?.source === board ? state : null
  const compute = (input: PairInput) => {
    if (!board || !rules || !router) throw new Error('正在读取设计规则')
    return planPair(board, rules, input, mode, router)
  }
  const tip = (raw: Point): PairLeg => {
    const { layer, input } = current!
    const pad = pads.find(
      (p) => p.pad.net === input.net && p.layers.includes(layer) && insidePad(p, raw),
    )
    const port = pad && pairPort(pads, pad, layer)
    return {
      layer,
      end: { x: Math.round(raw.x * 20) / 20, y: Math.round(raw.y * 20) / 20 },
      ...(port ? { port } : {}),
    }
  }
  const preview = useMemo(() => {
    if (!current || !board || !rules || !router) return null
    const fixed = current.input
    try {
      const leg = cursor ? tip(cursor) : null
      return { result: compute(leg ? { ...fixed, legs: [...fixed.legs, leg] } : fixed), error: '' }
    } catch (e) {
      try {
        return { result: compute(fixed), error: (e as Error).message }
      } catch {
        return null
      }
    }
  }, [current, board, rules, router, cursor, pads, mode])
  const stop = () => {
    set(null)
    move(null)
  }
  const finish = (input: PairInput) => {
    const ops = compute(input).ops
    if (ops.length) void edit(ops)
    stop()
  }
  function accept(point: Point, via: boolean, double = false) {
    if (!current) return false
    let legs = current.input.legs
    const leg = tip(point)
    if (
      via &&
      legs.length &&
      Math.hypot(legs.at(-1)!.end.x - point.x, legs.at(-1)!.end.y - point.y) < 0.001 &&
      !legs.at(-1)!.via
    )
      legs = legs.slice(0, -1)
    const input = { ...current.input, legs: [...legs, { ...leg, via }] }
    try {
      compute(input)
      if (!via && (leg.port || double)) finish(input)
      else {
        set({
          ...current,
          input,
          layer: via ? (current.layer === 'F.Cu' ? 'B.Cu' : 'F.Cu') : current.layer,
        })
        move(null)
      }
    } catch (e) {
      notify((e as Error).message)
    }
    return true
  }
  return {
    active: !!current,
    stop,
    move,
    begin(pad: PlacedPad, layer: string) {
      const start = pairPort(pads, pad, layer)
      if (!start || !board) return false
      set({ input: { start, net: pad.pad.net, legs: [] }, source: board, layer, first: layer })
      move(null)
      return true
    },
    click: (p: Point, double: boolean) => accept(p, false, double),
    key(key: string) {
      if (!current) return false
      if (key === 'Escape') {
        stop()
        return true
      }
      if (key === 'Enter') {
        try {
          finish(current.input)
        } catch (e) {
          notify((e as Error).message)
        }
        return true
      }
      if (key === 'Backspace') {
        const legs = current.input.legs.slice(0, -1)
        if (!current.input.legs.length) stop()
        else
          set({
            ...current,
            input: { ...current.input, legs },
            layer: current.input.legs.at(-1)!.layer,
          })
        return true
      }
      if (key.toLowerCase() === 'v') {
        const at = cursor ?? current.input.legs.at(-1)?.end
        if (at) accept(at, true)
        return true
      }
      return false
    },
    hint: current
      ? `差分对 ${current.input.net} · ${current.layer} · 耦合 ${preview?.result.coupled.toFixed(2) ?? '0'} mm · 未耦合 ${preview?.result.uncoupled.toFixed(2) ?? '0'} mm · 长度差 ${preview?.result.skew.toFixed(3) ?? '0'} mm · V 成对换层 · ${preview?.error || '点击拐点或目标焊盘，Esc 取消'}`
      : null,
    overlay: current && preview && (
      <g data-testid="board-pair-preview" pointerEvents="none">
        {preview.result.lines.flat().map((r, i) => (
          <polyline
            key={i}
            fill="none"
            stroke={i < preview.result.lines[0].length ? '#ff696b' : '#ffbd62'}
            strokeWidth={r.width}
            points={r.points.map((p) => p.x + ',' + p.y).join(' ')}
          />
        ))}
        {preview.result.vias.flat().map((v, i) => (
          <circle key={i} cx={v.at.x} cy={v.at.y} r={v.size / 2} fill="#bfc7d0" />
        ))}
      </g>
    ),
  }
}
