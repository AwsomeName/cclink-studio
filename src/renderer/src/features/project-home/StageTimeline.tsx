import { useLayoutEffect, useRef, useState } from 'react'

import type { PlanJob } from '@shared/project-home-plan'

type Stage = { name: string; date: string; current: boolean } & (
  | { jobs: PlanJob[] }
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
  draftJobs?: PlanJob[]
  onJob?: (stage: number, job: number, keyboard: boolean) => void
  onEdit?: (stage: number, job: number | 'new', doubleClick?: boolean) => void
  readonlyLabel?: string
  /** Edits to several stages are collected in one draft. */
  collect?: boolean
}

export function StageTimeline({
  selection,
  expanded,
  draftJobs,
  onJob,
  onEdit,
  readonlyLabel,
  collect,
}: Props) {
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
      {stages.map((s, i) => {
        const jobs = 'jobs' in s ? (i === index && draftJobs ? draftJobs : s.jobs) : []
        const count = jobs.filter((j) => j.done).length
        const blocked = draftJobs && !collect && i !== index
        return (
          <li key={keys[i]} className={!legacy && i === index ? 'is-selected' : undefined}>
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
              {legacy && 'work' in s ? (
                <>
                  <strong>{s.name}</strong>
                  <span className="sh-tasks">
                    {s.work.map((text, j) => (
                      <span key={j}>{text}</span>
                    ))}
                  </span>
                </>
              ) : (
                <span className="ph-stage-title">
                  <strong>{s.name}</strong>
                  {!!jobs.length && (
                    <span className={'stage-progress' + (count === jobs.length ? ' green' : '')}>
                      {count}/{jobs.length}
                    </span>
                  )}
                </span>
              )}
            </button>
            {!legacy && (
              <div className="ph-tasks">
                {jobs.map((job, j) => (
                  <span key={j} title={blocked ? '请先保存或取消当前阶段的编辑' : readonlyLabel}>
                    <button
                      type="button"
                      className={'task-item' + (job.done ? ' is-done' : '')}
                      role="checkbox"
                      aria-checked={job.done}
                      disabled={!onJob || blocked}
                      title={
                        onJob && !blocked
                          ? job.text +
                            (draftJobs || collect ? ' · 点击修改草稿' : ' · 单击勾选，双击编辑')
                          : undefined
                      }
                      onClick={(e) => {
                        // The second click belongs to dblclick, even if the first write has settled.
                        if (e.detail === 2 && onEdit) return
                        onJob?.(i, j, e.detail === 0)
                      }}
                      onDoubleClick={() => onEdit?.(i, j, true)}
                    >
                      <span className="task-checkbox" aria-hidden="true" />
                      <span className="task-text">{job.text}</span>
                    </button>
                  </span>
                ))}
                {i === index && onEdit && !draftJobs && (
                  <button className="task-quick-add" onClick={() => onEdit(i, 'new')}>
                    ＋ 记一条新事项…
                  </button>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
