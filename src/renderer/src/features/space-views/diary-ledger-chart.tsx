import { spaceServices } from '../space-host/services'
/** Chart pieces shared by the 财务 / 健康 / 心理 pages (same look, same hover tips). */
import { useLayoutEffect, useRef, useState } from 'react'
import type { DiaryLedgerRow } from './diary-ledger'
import { shiftDate } from './diary-ledger'

export const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export const short = (date: string): string =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`
export const dayLabel = (date: string): string =>
  `${short(date)} ${weekdays[new Date(date + 'T00:00:00Z').getUTCDay()]}`
export const sourceLabel = (row: DiaryLedgerRow): string =>
  row.source.kind === 'own'
    ? '手记'
    : `日记 ${row.source.diaryDate.slice(5).replace('-', '')}${row.source.extracted ? ' · AI' : ''}`

/** The record file's text; a file that does not exist yet reads as empty. */
export async function readRecordFile(workspacePath: string, name: string): Promise<string> {
  const entries = await spaceServices.fs.readDir(workspacePath)
  const entry = entries.find((item) => item.name === name && item.type === 'file')
  if (!entry) return ''
  const result = await spaceServices.fs.readFile(entry.path)
  return result.encoding === 'utf-8' ? result.content : ''
}

export function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

export const CHART_HEIGHT = 170
export const PAD = { left: 44, right: 12, top: 10, bottom: 26 }

export interface Tip {
  x: number
  y: number
  title: string
  detail: string
}

export function ChartTip({
  tip,
  width,
}: {
  tip: Tip | null
  width: number
}): React.ReactElement | null {
  if (!tip) return null
  const right = tip.x > width / 2
  return (
    <div
      className="diary-ledger-tip"
      role="status"
      style={{
        top: Math.max(0, tip.y - 44),
        ...(right ? { right: width - tip.x + 12 } : { left: tip.x + 12 }),
      }}
    >
      <b>{tip.title}</b>
      <span>{tip.detail}</span>
    </div>
  )
}

/** Gridline values covering [lo, hi]: about four steps of 1, 2 or 5 × 10ⁿ. */
export function niceTicks(lo: number, hi: number): number[] {
  const raw = (hi - lo) / 4 || 1
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw
  const ticks: number[] = []
  for (let v = Math.floor(lo / step) * step; ; v += step) {
    ticks.push(Math.round(v * 100) / 100)
    if (v >= hi - 1e-9) break
  }
  return ticks
}

export function dateTicks(days: number, every: number): number[] {
  const ticks: number[] = []
  for (let i = days - 1; i >= 0; i -= every) ticks.unshift(i)
  return ticks.filter((i, index) => index === ticks.length - 1 || days - 1 - i >= every / 2)
}

export const lastDays = (today: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => shiftDate(today, i - count + 1))
/** Rows by day; rows arrive newest source first, so the first one is the newest. */
export function byDay(rows: DiaryLedgerRow[], field: string): Map<string, DiaryLedgerRow[]> {
  const days = new Map<string, DiaryLedgerRow[]>()
  for (const row of rows) {
    if (!row.cells[field]) continue
    days.set(row.date, [...(days.get(row.date) ?? []), row])
  }
  return days
}
