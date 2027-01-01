import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { homeHeadings } from '@shared/home-markdown'
import { parseProjectHome, type ProjectHome } from '@shared/project-home-v2'
import { jobsToText, toggleJob } from '@shared/project-home-plan'
import {
  draftContent,
  draftJobs,
  moveDraft,
  hasChanges,
  toggleDraftJob,
  replaceDraft,
  usePlanDrafts,
  type PlanDraft,
} from './plan-draft'
import { StageTimeline, useStageSelection } from './StageTimeline'
import { PlanNotepad } from './PlanNotepad'

export class PlanConflict extends Error {}
export type PlanActions = {
  savePlan?: (base: string, content: string) => Promise<void>
  refresh?: () => Promise<void>
  readOnlySource?: 'Hub 快照只读'
  /** Each save is a remote Agent turn, so clicks are collected until the user saves. */
  collect?: boolean
  /** Identifies drafts when the path alone is ambiguous. Defaults to origin. */
  draftScope?: string
  /** A save that outlives this card, e.g. after switching projects and back. */
  saving?: { retry?: () => void; message: string; view?: () => void; stop: () => void }
  unavailable?: string
}
type Props = PlanActions & {
  doc: ProjectHome
  origin: string
  raw: string
  all: ReactNode
  link: (ref: string, key: number) => ReactNode
  adjust?: () => void
}
type Toggle = { before: string; after: string }
type ToggleResult = Promise<Toggle | null>
type MouseClick = { stage: string; job: number } & (
  | { timer: ReturnType<typeof setTimeout>; run: () => void }
  | { result: ToggleResult; cancelQueued: () => void }
)
type Toast = { text: string; undo?: Toggle }
type Guard = 'cancel' | 'refresh' | number
const errorText = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请重试')

function copyText(raw: string, draft?: PlanDraft) {
  if (draft?.source !== undefined) {
    try {
      return copyText(draftContent(draft))
    } catch {
      // An unfinished stage cannot be merged. Copy it as typed.
    }
  }
  if (draft) {
    const { stage, date, acceptance, markdown } = draft
    return [
      stage.heading.replace(stage.date, () => date),
      markdown ?? jobsToText(draftJobs(draft)),
      '**验收** ' + acceptance,
      ...stage.refs,
    ].join('\n')
  }
  const source = raw.split(/\r?\n/)
  const lines = source.slice(source.indexOf('---', 1) + 1)
  const page = homeHeadings(lines.join('\n')).find((h) => h.name === '未来规划')
  return page ? lines.slice(page.start, page.until).join('\n') : '## 未来规划'
}

// Keep the controller mounted in ProjectHome while the two tabs place the card in different columns.
export function usePlanCard({
  doc,
  origin,
  raw,
  all,
  link,
  adjust,
  savePlan,
  refresh,
  readOnlySource,
  collect,
  draftScope = origin,
  saving,
  unavailable,
}: Props) {
  const draft = usePlanDrafts((s) =>
    savePlan
      ? s.drafts.find((d) => d.workspace === draftScope && d.project === doc.meta.project)
      : undefined,
  )
  const base = draft?.base
  const plans = useMemo(
    () => (base && base !== raw ? parseProjectHome(base).plans : doc.plans),
    [base, raw, doc],
  )
  const selection = useStageSelection(plans)
  const index = draft ? plans.findIndex((p) => p.name === draft.stage.name) : selection.index
  const stage = plans[index]
  const [expanded, setExpanded] = useState(false)
  const [focus, setFocus] = useState<number | 'new'>()
  const [guard, setGuard] = useState<Guard>()
  const [error, fail] = useState('')
  const [conflicted, setConflict] = useState(false)
  const [toast, notify] = useState<Toast>()
  const [working, setBusy] = useState<'save' | 'refresh' | 'toggle' | 'edit'>()
  const writing = useRef(false)
  const busy = working ?? (saving ? 'save' : undefined)
  const locked = () => writing.current || !!saving
  // Keep the system's first click associated with its own write, independently of the toast.
  const mouse = useRef<MouseClick | null>(null)
  const tail = useRef<ToggleResult | null>(null)
  const mounted = useRef(false)
  const dirty = draft && hasChanges(draft)
  const conflict = !!unavailable || conflicted || (!!draft && (draft.source ?? draft.base) !== raw)
  const hub = !!readOnlySource
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (mouse.current && 'timer' in mouse.current) clearTimeout(mouse.current.timer)
      mouse.current = null
    }
  }, [])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => notify(undefined), 3800)
    return () => clearTimeout(timer)
  }, [toast])

  function report(e: unknown) {
    fail(errorText(e))
    if (e instanceof PlanConflict) setConflict(true)
    notify(undefined)
  }
  function discard(to?: number) {
    setGuard(undefined)
    fail('')
    setConflict(false)
    if (draft) replaceDraft(draft)
    selection.step(to ?? index)
    setFocus(undefined)
  }
  function step(to: number) {
    if (!plans[to] || index === to || locked()) return
    if (!draft) return selection.step(to)
    if (dirty && collect) return void move(to)
    if (dirty) setGuard(to)
    else discard(to)
  }
  function move(to: number) {
    if (!draft) return
    try {
      const next = moveDraft(draft, plans[to].name)
      replaceDraft(draft, next)
      selection.step(to)
      setFocus(undefined)
      setGuard(undefined)
      fail('')
      return next
    } catch (e) {
      fail(errorText(e))
    }
  }
  function open(source: string, stage: PlanDraft['stage']): PlanDraft {
    return {
      workspace: draftScope,
      project: doc.meta.project,
      base: source,
      stage,
      jobs: stage.jobs,
      date: stage.date,
      acceptance: stage.acceptance,
      pending: '',
    }
  }
  async function perform(kind: 'save' | 'refresh' | 'edit', action: () => Promise<void>) {
    if (
      locked() ||
      (kind !== 'edit' && (tail.current || (mouse.current && 'timer' in mouse.current)))
    )
      return
    mouse.current = null
    writing.current = true
    setBusy(kind)
    if (kind !== 'edit') fail('')
    notify(undefined)
    setGuard(undefined)
    try {
      await action()
    } catch (e) {
      report(e)
    } finally {
      writing.current = false
      setBusy(undefined)
    }
  }
  function save() {
    if (!draft || !savePlan || conflict) return
    void perform('save', async () => {
      const source = draft.source ?? draft.base
      const content = draftContent(draft)
      if (!collect || content !== source) await savePlan(source, content)
      discard()
      notify({ text: '已保存并回读 STUDIO_HOME.md' })
    })
  }
  function reload(force = false) {
    if (!refresh) return
    if (!force && dirty) return setGuard('refresh')
    void perform('refresh', async () => {
      await refresh()
      discard()
      if (!hub) notify({ text: '已从 STUDIO_HOME.md 刷新最新计划' })
    })
  }
  function cancel() {
    if (locked()) return
    if (dirty) setGuard('cancel')
    else discard()
  }
  async function restore(change: Toggle) {
    if (!savePlan) throw Error('当前计划只读')
    // savePlan checks the exact post-toggle bytes and hash again, including when
    // React hasn't rendered the preceding readback yet.
    await savePlan(change.after, change.before)
  }
  function edit(i: number, j: number | 'new', doubleClick = false) {
    if (!savePlan || draft || locked()) return
    const target = plans[i]
    const first = mouse.current
    if (first && 'timer' in first) {
      clearTimeout(first.timer)
      if (!doubleClick) first.run()
    }
    if (doubleClick && first) {
      if ('result' in first) first.cancelQueued()
      if (first.stage !== target.name || first.job !== j) {
        mouse.current = null
        if (!tail.current) setBusy(undefined)
        report(new PlanConflict('计划已变化，请刷新后重试'))
        return
      }
    }
    const revert = doubleClick && first && 'result' in first ? first.result : null
    const wait = revert ?? tail.current
    setFocus(j)
    void perform('edit', async () => {
      let source = raw
      if (wait) {
        const change = await wait
        if (!mounted.current || !change) return
        if (revert && change.before !== change.after) {
          try {
            await restore(change)
          } catch (e) {
            throw new PlanConflict('双击后未能还原勾选，未进入编辑。' + errorText(e))
          }
          source = change.before
        } else source = change.after
      }
      if (!mounted.current) return
      const stage =
        source === raw ? target : parseProjectHome(source).plans.find((p) => p.name === target.name)
      if (
        !stage ||
        stage.heading !== target.heading ||
        (j !== 'new' && stage.jobs[j]?.text !== target.jobs[j]?.text)
      )
        throw new PlanConflict('计划已变化，请刷新后重试')
      selection.step(i)
      setBusy(undefined)
      fail('')
      notify(undefined)
      replaceDraft(undefined, open(source, stage))
    })
  }
  function clickJob(i: number, j: number, keyboard: boolean) {
    if (!savePlan || locked()) return
    if (collect) {
      const current = draft && i !== index ? move(i) : (draft ?? open(raw, plans[i]))
      if (!current) return
      if (!draft) {
        selection.step(i)
        setFocus(undefined)
        notify(undefined)
        fail('')
      }
      replaceDraft(draft && current, toggleDraftJob(current, j))
      return
    }
    if (draft) {
      if (i !== index) return
      replaceDraft(draft, toggleDraftJob(draft, j))
      return
    }
    const waiting = mouse.current
    if (waiting && 'timer' in waiting) {
      clearTimeout(waiting.timer)
      waiting.run()
    }
    mouse.current = null
    // Capture the predecessor at click time, even if it settles during the double-click delay.
    const previous = tail.current
    const target = plans[i]
    const run = () => {
      setBusy('toggle')
      notify(undefined)
      fail('')
      let cancelled = false
      const task = (async () => {
        const before = previous ? (await previous)?.after : raw
        if (!mounted.current || before === undefined) return null
        // A double click can arrive while this item is still queued behind another.
        // In that case the predecessor's verified bytes already are the desired base.
        if (cancelled) return { before, after: before }
        const current =
          before === raw
            ? target
            : parseProjectHome(before).plans.find((p) => p.heading === target.heading)
        const job = current?.jobs[j]
        if (
          !current ||
          !job ||
          job.line !== target.jobs[j].line ||
          job.text !== target.jobs[j].text
        )
          throw new PlanConflict('计划已变化，请刷新后重试')
        const after = toggleJob(before, current, job, !job.done)
        await savePlan(before, after)
        if (!writing.current)
          notify({
            text:
              (job.done ? '已恢复待办' : '已完成') +
              '「' +
              job.text.slice(0, 18) +
              '」并保存到 STUDIO_HOME.md',
            undo: { before, after },
          })
        return { before, after }
      })()
        .catch((e) => {
          report(e)
          return null
        })
        .finally(() => {
          if (tail.current === task) {
            tail.current = null
            if (!writing.current && !(mouse.current && 'timer' in mouse.current)) setBusy(undefined)
          }
        })
      tail.current = task
      if (!keyboard)
        mouse.current = {
          stage: target.name,
          job: j,
          result: task,
          cancelQueued: () => {
            cancelled = true
          },
        }
    }
    if (keyboard) run()
    else {
      notify(undefined)
      setBusy('toggle')
      mouse.current = { stage: target.name, job: j, run, timer: setTimeout(run, 210) }
    }
  }
  function undo(change: Toggle) {
    if (!savePlan || draft) return
    void perform('save', async () => {
      if (raw !== change.after) throw new PlanConflict('首页已变化，无法撤销，未覆盖文件。')
      await restore(change)
      notify({ text: '已撤销刚才的勾选' })
    })
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(copyText(raw, draft))
      notify({ text: draft ? '已复制当前草稿' : '已复制「未来规划」Markdown 片段' })
    } catch {
      notify({ text: '复制失败，请检查剪贴板权限' })
    }
  }
  const blocked = !!busy
  const done = stage?.jobs.filter((j) => j.done).length
  const plan = (
    <section
      className="ph-card ph-plan"
      data-workspace-brief-editor={draft ? '' : undefined}
      onKeyDown={(e) => {
        if (!draft || e.nativeEvent.isComposing || e.keyCode === 229) return
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
          e.preventDefault()
          e.stopPropagation()
          if (!e.repeat) save()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (guard !== undefined) setGuard(undefined)
          else cancel()
        }
      }}
    >
      <div className="ph-head">
        <div className="ph-line">
          <h2>开发计划</h2>
          {draft ? (
            <span className={'ph-label ' + (dirty ? 'amber' : 'blue')}>
              {dirty ? '未保存' : '记事本编辑中'}
            </span>
          ) : (
            readOnlySource && <span className="ph-label amber">{readOnlySource}</span>
          )}
        </div>
        <div className="ph-line plan-actions">
          {refresh && (
            <button
              className="plan-refresh"
              aria-label="刷新"
              disabled={blocked}
              title={hub ? '重新读取 Hub 本机快照' : '重新读取 STUDIO_HOME.md'}
              onClick={() => reload()}
            >
              <span aria-hidden="true" className={busy === 'refresh' ? 'spin' : ''}>
                ↻
              </span>
              刷新
            </button>
          )}
          {draft ? (
            <>
              <button className="ph-btn" disabled={!!busy} onClick={cancel}>
                取消
              </button>
              <button className="ph-btn primary" disabled={!!busy || conflict} onClick={save}>
                {busy === 'save' ? '保存中…' : '保存 (⌘S)'}
              </button>
            </>
          ) : (
            savePlan &&
            stage && (
              <button
                className="ph-btn plan-edit"
                aria-label="编辑"
                disabled={blocked || conflict}
                onClick={() => edit(index, 0)}
              >
                编辑
              </button>
            )
          )}
          {plans.some((p) => p.jobs.length > 0) && (
            <button
              className="ph-expand"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '收起' : '展开全部'}
            </button>
          )}
          {all}
        </div>
      </div>
      {readOnlySource && (
        <div className="plan-banner info" role="alert">
          <span>刷新只重读 Hub 本机快照或目录，不会联网同步。</span>
          <div className="ph-line">
            <button className="ph-btn" onClick={() => void copy()}>
              复制 Markdown
            </button>
          </div>
        </div>
      )}
      {saving && (
        <div className="plan-banner info" role="status">
          <span>
            {saving.retry ? 'STUDIO_HOME.md 待核对' : '远端 Agent 正在写入 STUDIO_HOME.md'} ·{' '}
            {saving.message}
          </span>
          <div className="ph-line">
            {saving.view && (
              <button className="ph-btn" onClick={saving.view}>
                查看会话
              </button>
            )}
            {saving.retry && (
              <button className="ph-btn" onClick={saving.retry}>
                重新核对
              </button>
            )}
            <button className="ph-btn" onClick={saving.stop}>
              停止等待
            </button>
          </div>
        </div>
      )}
      {guard !== undefined && (
        <div className="plan-banner" role="alert">
          <span>当前阶段有未保存的修改。{guard === 'refresh' ? '刷新将放弃这些修改。' : ''}</span>
          <div className="ph-line">
            <button className="ph-btn" onClick={() => setGuard(undefined)}>
              继续编辑
            </button>
            <button
              className="ph-btn primary"
              onClick={() =>
                guard === 'refresh'
                  ? reload(true)
                  : discard(typeof guard === 'number' ? guard : undefined)
              }
            >
              {guard === 'refresh' ? '放弃修改并刷新' : '放弃修改'}
            </button>
          </div>
        </div>
      )}
      {(error || (conflict && busy !== 'save')) && (
        <div className="plan-banner error" role="alert">
          <span>
            {conflict &&
              !conflicted &&
              (unavailable || 'STUDIO_HOME.md 已被外部修改，未覆盖最新内容。')}
            {error}
          </span>
          {conflict && (
            <div className="ph-line">
              {draft && (
                <>
                  <button className="ph-btn" onClick={() => void copy()}>
                    复制当前草稿
                  </button>
                  <span>刷新将放弃当前草稿</span>
                </>
              )}
              <button className="ph-btn primary" disabled={!!busy} onClick={() => reload(true)}>
                刷新最新内容
              </button>
            </div>
          )}
        </div>
      )}
      {stage ? (
        <>
          <StageTimeline
            selection={{ ...selection, index, active: stage, step }}
            expanded={expanded}
            readonlyLabel={readOnlySource}
            collect={collect}
            draftJobs={draft && (draft.markdown === undefined ? draft.jobs : draftJobs(draft))}
            onJob={
              savePlan && (!conflict || draft) && (!busy || busy === 'toggle')
                ? clickJob
                : undefined
            }
            onEdit={savePlan && !conflict && !draft ? edit : undefined}
          />
          {draft ? (
            <PlanNotepad
              draft={draft}
              focus={focus}
              change={(d) => replaceDraft(draft, d)}
              busy={!!busy && busy !== 'edit'}
              conflict={conflict}
              refresh={() => reload()}
              cancel={cancel}
              save={save}
            />
          ) : (
            <div className="ph-box" aria-live="polite">
              <div className="ph-line">
                <b>{stage.name}</b>
                {stage.current && <span className="ph-label blue">当前阶段</span>}
                <small>{stage.date}</small>
                <span className={'ph-label ' + (done && done === stage.jobs.length ? 'green' : '')}>
                  已完成 {done} / {stage.jobs.length}
                </span>
                <span className="ph-grow" />
                {stage.refs.map(link)}
              </div>
              {!expanded && !!stage.jobs.length && (
                <div className="ph-jobs" role="list" aria-label="本阶段完整事项">
                  {stage.jobs.map((job, i) => (
                    <span key={i} role="listitem">
                      {job.text}
                    </span>
                  ))}
                </div>
              )}
              <p>
                <strong>验收　</strong>
                {stage.acceptance}
              </p>
            </div>
          )}
          <div className="ph-head ph-foot">
            <small>
              {doc.info.get('排期说明')} 勾选仅记录规划清单进度，不改变「研发进度」的验证状态。
            </small>
            {adjust && !draft && (
              <button className="ph-link" disabled={blocked || conflict} onClick={adjust}>
                调整日期
              </button>
            )}
          </div>
        </>
      ) : (
        <small>未登记</small>
      )}
      {toast && !busy && (
        <div className="plan-toast" role="status">
          {toast.text}
          {toast.undo && (
            <button className="ph-link" onClick={() => undo(toast.undo!)}>
              撤销
            </button>
          )}
        </div>
      )}
    </section>
  )
  return { plan, stage, step, selection, plans }
}
