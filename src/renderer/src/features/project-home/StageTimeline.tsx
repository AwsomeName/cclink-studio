import { useLayoutEffect, useRef, useState } from 'react'

type Stage = { name: string; date: string; current: boolean } & (
  | { jobs: string[] }
  | { work: string[] }
)

export function useStageSelection<T extends Stage>(stages: T[]) {
  // A date edit can reorder the plan. Legacy documents also allow repeated names.
  const [choice, select] = useState<string>()
  const occurrences = new Map<string, number>()
  const keys = stages.map(({ name }) => {
    const count = occurrences.get(name) ?? 0
    occurrences.set(name, count + 1)
    return name + '\n' + count
  })
  const chosen = keys.indexOf(choice ?? '')
  const current = stages.findIndex((s) => s.current)
  const index = chosen >= 0 ? chosen : Math.max(0, current)
  function step(to: number) {
    if (keys[to]) select(keys[to])
  }
  return { stages, keys, index, current, active: stages[index], step }
}

type Props = {
  selection: ReturnType<typeof useStageSelection>
  expanded?: boolean
}

export function StageTimeline({ selection, expanded }: Props) {
  const { stages, keys, index, step } = selection
  const track = useRef<HTMLOListElement>(null)
  const legacy = expanded === undefined
  const prefix = legacy ? 'sh' : 'ph'
  useLayoutEffect(() => {
    const list = track.current
    const node = list?.children[index]
    if (!list || !(node instanceof HTMLElement)) return
    // Only scroll the horizontal track, never the surrounding project page.
    const center = () => {
      if (
        node.offsetLeft < list.scrollLeft ||
        node.offsetLeft + node.offsetWidth > list.scrollLeft + list.clientWidth
      )
        list.scrollLeft = node.offsetLeft + (node.offsetWidth - list.clientWidth) / 2
    }
    center()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(center)
    observer?.observe(list)
    return () => observer?.disconnect()
  }, [index, stages, expanded])

  return (
    <ol
      className={legacy ? 'sh-stages' : 'ph-time'}
      ref={track}
      aria-label="按预计完成日排列的阶段"
      data-expanded={expanded}
    >
      {stages.map((s, i) => (
        <li key={keys[i]}>
          <button
            type="button"
            aria-current={s.current ? 'step' : undefined}
            aria-pressed={i === index}
            onClick={() => step(i)}
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
              e.preventDefault()
              const to =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? stages.length - 1
                    : i + (e.key === 'ArrowRight' ? 1 : -1)
              step(to)
              track.current?.children[to]?.querySelector('button')?.focus({ preventScroll: true })
            }}
          >
            <span className={prefix + '-date'}>
              {legacy ? s.date.replaceAll('-', '.') || '待排期' : s.date}
            </span>
            <span aria-hidden="true" className={prefix + '-axis'}>
              <i />
            </span>
            <strong>{s.name}</strong>
            <span className={prefix + '-tasks'}>
              {('jobs' in s ? s.jobs : s.work).map((text, j) => (
                <span key={j}>{text}</span>
              ))}
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}
