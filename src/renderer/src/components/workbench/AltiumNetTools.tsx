import { useEffect, useMemo, useRef, useState } from 'react'
import type { AltiumBoardComponent, AltiumSheetNet } from '@shared/altium-preview'
import { pinsOf, searchSheet, type SheetSearchHit } from './altium-sheet-search'
import './altium-net.css'

/** What the sheet has picked: a part (by designator) or a net (index into nets). */
export type SheetPick = { kind: 'component'; designator: string } | { kind: 'net'; index: number }

/**
 * Every net as an invisible click target, plus the picked net drawn on top. Lives in the same
 * viewBox and CSS transform as the sheet image; `zoom` keeps strokes a constant width on screen.
 */
export function AltiumNetOverlay({
  width,
  height,
  nets,
  highlighted,
  transform,
  zoom,
}: {
  width: number
  height: number
  nets: AltiumSheetNet[]
  /** Nets to draw highlighted (the picked net, or every net of a picked part). */
  highlighted: number[]
  transform: string
  zoom: number
}): React.ReactElement {
  const paths = useMemo(
    () =>
      nets.map((net) => {
        let d = ''
        for (let index = 0; index + 3 < net.segments.length; index += 4) {
          const [x1, y1, x2, y2] = net.segments.slice(index, index + 4)
          d += `M${x1} ${y1}L${x2} ${y2}`
        }
        return d
      }),
    [nets],
  )
  return (
    <svg
      className="altium-nets"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ transform, ['--net-px' as string]: 1 / zoom }}
      aria-hidden="true"
    >
      {paths.map((d, index) =>
        d ? <path key={index} className="altium-net-hit" data-net={index} d={d} /> : null,
      )}
      {highlighted.map((index) =>
        paths[index] ? (
          <path key={`on-${index}`} className="altium-net-on" d={paths[index]} />
        ) : null,
      )}
    </svg>
  )
}

/** ⌘F box over the sheet: type, ↑↓ to choose, Enter to go, Esc to close. */
export function AltiumSheetSearch({
  components,
  nets,
  onPick,
  onClose,
}: {
  components: AltiumBoardComponent[]
  nets: AltiumSheetNet[]
  onPick: (pick: SheetPick) => void
  onClose: () => void
}): React.ReactElement {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const hits = useMemo(() => searchSheet(query, components, nets), [query, components, nets])
  useEffect(() => input.current?.focus(), [])
  useEffect(() => setActive(0), [query])
  const choose = (hit: SheetSearchHit | undefined): void => {
    if (!hit) return
    onPick(
      hit.kind === 'component'
        ? { kind: 'component', designator: hit.designator }
        : { kind: 'net', index: hit.index },
    )
  }
  return (
    <div
      className="altium-search"
      role="search"
      // The stage pans on pointer drags; typing and clicking here must not reach it.
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <input
        ref={input}
        type="search"
        aria-label="搜索位号或网络"
        placeholder="搜索位号、参数或网络名"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            setActive((index) => Math.min(index + 1, hits.length - 1))
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((index) => Math.max(index - 1, 0))
          } else if (event.key === 'Enter') {
            event.preventDefault()
            choose(hits[active])
          }
        }}
      />
      {query.trim() && (
        <ul role="listbox" aria-label="搜索结果">
          {hits.length === 0 && <li className="altium-search-empty">本页没有匹配的位号或网络</li>}
          {hits.map((hit, index) => (
            <li
              key={hit.kind === 'component' ? `c-${hit.designator}` : `n-${hit.index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? 'active' : undefined}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(hit)}
            >
              <strong>{hit.kind === 'component' ? hit.designator : hit.name}</strong>
              <span>
                {hit.kind === 'component' ? (hit.detail ?? '元件') : `网络 · ${hit.detail}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Below the sheet: the picked part with each pin's net, or the picked net with its pins. */
export function AltiumNetInspector({
  pick,
  components,
  nets,
  onPick,
  onClose,
}: {
  pick: SheetPick
  components: AltiumBoardComponent[]
  nets: AltiumSheetNet[]
  onPick: (pick: SheetPick) => void
  onClose: () => void
}): React.ReactElement | null {
  if (pick.kind === 'component') {
    const part = components.find((item) => item.designator === pick.designator)
    const pins = pinsOf(pick.designator, nets)
    return (
      <section className="altium-net-inspector" aria-label={`元件 ${pick.designator}`}>
        <div className="altium-net-inspector-heading">
          <strong>{pick.designator}</strong>
          {part?.comment && <code>{part.comment}</code>}
          {part?.footprint && <span>封装 {part.footprint}</span>}
          <button type="button" onClick={onClose} aria-label="关闭检查条">
            ×
          </button>
        </div>
        {pins.length === 0 ? (
          <p className="altium-net-inspector-empty">本页没有找到这个元件的引脚连线</p>
        ) : (
          <ul>
            {pins.map((pin) => (
              <li key={`${pin.pin}-${pin.net}`}>
                <span>
                  {pin.pin}
                  {pin.name ? ` ${pin.name}` : ''}
                </span>
                <button type="button" onClick={() => onPick({ kind: 'net', index: pin.net })}>
                  {nets[pin.net]?.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    )
  }
  const net = nets[pick.index]
  if (!net) return null
  return (
    <section className="altium-net-inspector" aria-label={`网络 ${net.name}`}>
      <div className="altium-net-inspector-heading">
        <strong>{net.name}</strong>
        {net.aliases?.length ? <span>又名 {net.aliases.join('、')}</span> : null}
        {!net.named && <span>未命名网络，按首个引脚命名</span>}
        <span>{net.pins.length} 个引脚 · 仅本页</span>
        <button type="button" onClick={onClose} aria-label="关闭检查条">
          ×
        </button>
      </div>
      <ul>
        {net.pins.map((pin) => (
          <li key={`${pin.designator}-${pin.pin}`}>
            <button
              type="button"
              onClick={() => onPick({ kind: 'component', designator: pin.designator })}
            >
              {pin.designator}.{pin.pin}
            </button>
            {pin.name && <span>{pin.name}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}
