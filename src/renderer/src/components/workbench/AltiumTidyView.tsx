import { useEffect, useState } from 'react'
import type { AltiumDrawingPreview, AltiumSheetText } from '@shared/altium-preview'
import type { TextBox } from './altium-text-overlaps'
import type { TidyReply } from './altium-tidy.worker'
import { TIDY_LIMITS, type TidyResult } from './altium-text-tidy'
import './altium-tidy.css'

/** The tab owns its layout choice. Discard a worker and its projection when the sheet changes. */
export function useAltiumTidy(drawing: AltiumDrawingPreview, enabled: boolean, boxes: TextBox[]) {
  const [finished, setFinished] = useState<{
    drawing: AltiumDrawingPreview
    reply: TidyReply
  } | null>(null)
  useEffect(() => {
    setFinished(null)
    if (!enabled) return
    let worker: Worker | undefined
    const started = performance.now()
    const dispose = (): void => {
      clearTimeout(timer)
      worker?.terminate()
      if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
    const finish = (reply: TidyReply): void => {
      dispose()
      setFinished({
        drawing,
        reply: performance.now() - started >= TIDY_LIMITS.timeoutMs ? { status: 'timeout' } : reply,
      })
    }
    const timer = setTimeout(() => finish({ status: 'timeout' }), TIDY_LIMITS.timeoutMs)
    try {
      worker = new Worker(new URL('./altium-tidy.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event: MessageEvent<TidyReply>) => finish(event.data)
      worker.onerror = worker.onmessageerror = () => finish({ status: 'unavailable' })
      worker.postMessage({ drawing, boxes })
    } catch {
      finish({ status: 'unavailable' })
    }
    return dispose
  }, [drawing, enabled, boxes])
  const reply = enabled && finished?.drawing === drawing ? finished.reply : null
  return {
    texts: reply?.status === 'ready' ? reply.texts : drawing.texts,
    content: reply?.status === 'ready' ? reply.content : drawing.content,
    result: reply?.status === 'ready' ? reply.result : null,
    status: reply?.status,
  }
}

/** Dashed lines tying moved texts back to their parts, above the sheet image. */
export function AltiumTidyLeaders({
  result,
  texts,
  boxes,
  selected,
  width,
  height,
  transform,
  zoom,
}: {
  result: TidyResult
  texts: AltiumSheetText[]
  boxes: TextBox[]
  selected: string | null
  width: number
  height: number
  transform: string
  zoom: number
}): React.ReactElement | null {
  if (!result.moves.length) return null
  return (
    <svg
      className="altium-tidy-leaders"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ transform, ['--tidy-px' as string]: 1 / zoom }}
      aria-hidden="true"
    >
      {result.moves.map(({ index, leader }) => {
        const owner = texts[index].owner
        const active = owner?.kind === 'component' && owner.designator === selected
        const box = boxes[index]
        return (
          <g key={index} className={active ? 'selected' : undefined}>
            {leader && <line x1={leader[0]} y1={leader[1]} x2={leader[2]} y2={leader[3]} />}
            {active && (
              <rect
                x={box.x1 - 1}
                y={box.y1 - 1}
                width={box.x2 - box.x1 + 2}
                height={box.y2 - box.y1 + 2}
              />
            )}
          </g>
        )
      })}
    </svg>
  )
}

/** Corner switch between the original layout and the tidied, read-only one. */
export function AltiumTidySwitch({
  overlapCount,
  tidy,
  result,
  places,
  layoutStatus,
  onChange,
}: {
  overlapCount: number
  tidy: boolean
  result: TidyResult | null
  places: { before: number; after: number }
  layoutStatus: TidyReply['status'] | undefined
  onChange: (tidy: boolean) => void
}): React.ReactElement | null {
  if (!tidy && overlapCount === 0) return null
  let status: string
  if (!tidy) status = `原图有 ${overlapCount} 处文字重叠`
  else if (layoutStatus === 'timeout') status = '整理超时，已显示原图'
  else if (layoutStatus === 'unavailable') status = '缺少完整排版信息，已显示原图'
  else if (!result) status = '正在整理…'
  else {
    const stuck = result.stuck.length ? ` · ${result.stuck.length} 段过密未移动` : ''
    const counts = ` · 重叠 ${places.before} → ${places.after} 处`
    status = `已挪开 ${result.moves.length} 段文字${counts}${stuck}`
  }
  return (
    <div
      className={`altium-tidy-switch${tidy ? ' on' : ''}`}
      role="group"
      aria-label="文字排版"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span role="status">{status}</span>
      <button type="button" aria-pressed={tidy} onClick={() => onChange(!tidy)}>
        {tidy ? '看原图排版' : '整理文字（只读）'}
      </button>
    </div>
  )
}
