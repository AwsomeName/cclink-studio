import { create } from 'zustand'
import { parseProjectHome } from '@shared/project-home-v2'
import {
  editStage,
  jobsToText,
  textToJobs,
  type PlanStage,
  type StageDraft,
} from '@shared/project-home-plan'

export type PlanDraft = StageDraft & {
  workspace: string
  project: string
  base: string
  // The file as read, when `base` already carries unsaved edits to other stages.
  source?: string
  stage: PlanStage
  pending: string
  // Only one editable representation at a time. Preserve unfinished Markdown verbatim.
  markdown?: string
}

export function draftJobs(draft: PlanDraft) {
  if (draft.markdown !== undefined) return textToJobs(draft.markdown)
  return draft.pending.trim()
    ? [...draft.jobs, { text: draft.pending.trim(), done: false }]
    : draft.jobs
}

export function toggleDraftJob(draft: PlanDraft, index: number): PlanDraft {
  if (draft.markdown === undefined) {
    return {
      ...draft,
      jobs: draft.jobs.map((job, i) => (i === index ? { ...job, done: !job.done } : job)),
    }
  }
  // A click in the timeline must not normalize other unfinished lines in the text area.
  let item = 0
  const markdown = draft.markdown
    .split('\n')
    .map((line) => {
      const [job] = textToJobs(line)
      if (!job || item++ !== index) return line
      return jobsToText([{ ...job, done: !job.done }])
    })
    .join('\n')
  return { ...draft, markdown }
}

export function hasChanges(draft: PlanDraft) {
  const { stage, markdown, jobs } = draft
  return (
    (draft.source !== undefined && draft.source !== draft.base) ||
    draft.date !== stage.date ||
    draft.acceptance !== stage.acceptance ||
    !!draft.pending.trim() ||
    (markdown ?? jobsToText(jobs)) !== jobsToText(stage.jobs)
  )
}

export function draftContent(draft: PlanDraft) {
  return editStage(draft.base, draft.stage, { ...draft, jobs: draftJobs(draft) })
}
/** Keeps the current stage's edits and continues in another one, still unsaved. */
export function moveDraft(draft: PlanDraft, name: string): PlanDraft {
  const base = draftContent(draft)
  const stage = parseProjectHome(base).plans.find((p) => p.name === name)
  if (!stage) throw Error('计划已变化，请刷新后重试')
  return {
    workspace: draft.workspace,
    project: draft.project,
    source: draft.source ?? draft.base,
    base,
    stage,
    jobs: stage.jobs,
    date: stage.date,
    acceptance: stage.acceptance,
    pending: '',
  }
}

// Session memory only. A late save must never discard a replacement draft.
export const usePlanDrafts = create<{ drafts: PlanDraft[] }>(() => ({ drafts: [] }))
export function replaceDraft(previous: PlanDraft | undefined, next?: PlanDraft) {
  usePlanDrafts.setState(({ drafts }) => {
    if (previous && !drafts.includes(previous)) return { drafts }
    if (
      !previous &&
      next &&
      drafts.some((d) => d.workspace === next.workspace && d.project === next.project)
    )
      return { drafts }
    const others = drafts.filter((d) => d !== previous)
    return { drafts: next ? [next, ...others] : others }
  })
}
