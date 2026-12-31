import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { jobsToText, textToJobs, type PlanJob } from '@shared/project-home-plan'
import { draftJobs, type PlanDraft } from './plan-draft'

type Props = {
  draft: PlanDraft
  change: (draft: PlanDraft) => void
  focus: number | 'new' | undefined
  busy: boolean
  conflict: boolean
  refresh: () => void
  cancel: () => void
  save: () => void
}
export function PlanNotepad({
  draft,
  change,
  focus,
  busy,
  conflict,
  refresh,
  cancel,
  save,
}: Props) {
  const { stage, jobs, markdown, pending } = draft
  const list = useRef<HTMLDivElement>(null)
  const nextFocus = useRef(focus)
  useLayoutEffect(() => {
    const target = nextFocus.current
    if (target === undefined) return
    nextFocus.current = undefined
    const row =
      target === 'new'
        ? null
        : list.current?.querySelectorAll<HTMLInputElement>('.notepad-input')[target]
    ;(row ?? list.current?.querySelector<HTMLInputElement>('.notepad-add-row input'))?.focus()
  })
  function update(i: number, patch: Partial<PlanJob>) {
    change({ ...draft, jobs: jobs.map((j, index) => (index === i ? { ...j, ...patch } : j)) })
  }
  function remove(i: number) {
    nextFocus.current = Math.max(0, i - 1)
    change({ ...draft, jobs: jobs.filter((_, index) => index !== i) })
  }
  function move(i: number, delta: number) {
    const next = [...jobs]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    nextFocus.current = i + delta
    change({ ...draft, jobs: next })
  }
  function add() {
    if (!pending.trim()) return
    nextFocus.current = 'new'
    change({ ...draft, jobs: draftJobs(draft), pending: '' })
  }
  function key(e: KeyboardEvent<HTMLInputElement>, i?: number) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (i === undefined) return add()
      const next = [...jobs]
      next.splice(i + 1, 0, { text: '', done: false })
      nextFocus.current = i + 1
      change({ ...draft, jobs: next })
    } else if (e.key === 'Backspace' && i !== undefined && !jobs[i].text && jobs.length > 1) {
      e.preventDefault()
      remove(i)
    }
  }
  return (
    <fieldset className="ph-box ph-notepad" disabled={busy}>
      <div className="ph-head notepad-header">
        <div className="ph-line">
          <b>记事本编辑 · {stage.name}</b>
          {stage.current && <span className="ph-label blue">当前阶段</span>}
        </div>
        <div className="notepad-tabs" role="group" aria-label="编辑视图">
          <button
            aria-pressed={markdown === undefined}
            onClick={() => {
              if (markdown !== undefined)
                change({ ...draft, markdown: undefined, jobs: textToJobs(markdown) })
            }}
          >
            清单视图
          </button>
          <button
            aria-pressed={markdown !== undefined}
            onClick={() => {
              if (markdown === undefined)
                change({ ...draft, markdown: jobsToText(draftJobs(draft)), pending: '', jobs: [] })
            }}
          >
            纯文本 (Markdown)
          </button>
        </div>
      </div>
      {markdown !== undefined ? (
        <textarea
          className="notepad-textarea"
          aria-label="计划事项 Markdown"
          spellCheck={false}
          placeholder="- [ ] 输入事项（勾选写 - [x] ）"
          value={markdown}
          onChange={(e) => change({ ...draft, markdown: e.target.value })}
        />
      ) : (
        <div className="notepad-list" ref={list}>
          {jobs.map((job, i) => (
            <div key={i} className={'notepad-row' + (job.done ? ' is-done' : '')}>
              <button
                role="checkbox"
                aria-checked={job.done}
                aria-label={'切换事项 ' + (i + 1)}
                onClick={() => update(i, { done: !job.done })}
              >
                <span className="task-checkbox" aria-hidden="true" />
              </button>
              <input
                className="notepad-input"
                aria-label={'事项 ' + (i + 1)}
                value={job.text}
                placeholder="输入待办事项，按 Enter 换行新增…"
                onChange={(e) => update(i, { text: e.target.value })}
                onKeyDown={(e) => key(e, i)}
              />
              <div className="notepad-tools">
                <button title="上移" aria-label="上移" disabled={!i} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button
                  title="下移"
                  aria-label="下移"
                  disabled={i === jobs.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
                <button title="删除此条" aria-label="删除此条" onClick={() => remove(i)}>
                  ✕
                </button>
              </div>
            </div>
          ))}
          <div className="notepad-add-row">
            ＋
            <input
              aria-label="新增事项"
              placeholder="新增一条重点事项，按 Enter 添加…"
              value={pending}
              onKeyDown={(e) => key(e)}
              onChange={(e) => change({ ...draft, pending: e.target.value })}
            />
            <button className="plan-secondary" onClick={add}>
              添加
            </button>
          </div>
        </div>
      )}
      <div className="notepad-meta">
        <label>
          验收标准（可顺手修订）
          <textarea
            rows={2}
            value={draft.acceptance}
            onChange={(e) => change({ ...draft, acceptance: e.target.value })}
          />
        </label>
        <label>
          预计完成日
          <input
            value={draft.date}
            placeholder="YYYY-MM-DD 或 待排期"
            onChange={(e) => change({ ...draft, date: e.target.value })}
          />
        </label>
      </div>
      <div className="ph-head notepad-footer">
        <small>Enter 换行新增 · ⌘S / Ctrl+S 保存 · Esc 退出</small>
        <div className="ph-line">
          <button className="plan-secondary" onClick={refresh}>
            ↻ 刷新原文
          </button>
          <button className="ph-btn" onClick={cancel}>
            放弃修改
          </button>
          <button className="ph-btn primary" disabled={busy || conflict} onClick={save}>
            保存到 STUDIO_HOME.md
          </button>
        </div>
      </div>
    </fieldset>
  )
}
