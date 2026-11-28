import { planSources, sourceLabel, type Plan, type Research } from './research'

/**
 * A confirmed agreement changes only through a revision the user confirms. Revisions keep every
 * source already agreed (evidence read from them stays valid) and may add more. A 'sources'
 * revision only adds sources; changing scope or outcomes needs a 'goal' revision.
 */
const lower = (keys: string[]) => keys.map((k) => k.toLowerCase())
export function addedSources(before: Plan, after: Plan) {
  const old = lower(planSources(before))
  return planSources(after).filter((k) => !old.includes(k.toLowerCase()))
}
const sameTerms = (a: Plan, b: Plan) =>
  a.scope === b.scope &&
  a.output === b.output &&
  a.timing === b.timing &&
  JSON.stringify(a.outcomes ?? []) === JSON.stringify(b.outcomes ?? [])

/** Whether the affair is at a point where a revision may be confirmed. */
export const revisable = (r: Research) =>
  (r.phase === 'decide' && !!r.block) || (r.phase === 'done' && !!r.report?.gaps?.length)

export function proposalProblem(r: Research): string | null {
  const p = r.proposal
  if (!p || !r.plan) return '没有等待确认的约定修订'
  if (!revisable(r)) return '只有在 Owner 停下等你决定、或部分交付后才能修订约定'
  const kept = lower(planSources(p.plan))
  if (!planSources(r.plan).every((k) => kept.includes(k.toLowerCase())))
    return '修订不能去掉已确认的来源，已有证据依赖这些来源'
  if (r.plan.web && (!p.plan.web || p.plan.web.limit < r.plan.web.limit))
    return '修订不能降低已确认的联网次数'
  const added = addedSources(r.plan, p.plan)
  if (p.kind === 'sources') {
    if (!sameTerms(r.plan, p.plan)) return '只扩大来源的修订不能改范围或交付结果'
    if (!added.length) return '这次修订没有增加任何来源'
  } else if (sameTerms(r.plan, p.plan) && !added.length) return '修订后的约定与原约定相同'
  return null
}

/** One line for the revision history, the work log and the user's chat message. */
export function amendmentText(r: Research) {
  const p = r.proposal!
  const added = addedSources(r.plan!, p.plan).map((k) =>
    k === 'web' ? '公开网页 · 最多 ' + p.plan.web!.limit + ' 次' : sourceLabel(p.plan, k),
  )
  // A revision is for the required gaps; optional ones are listed only when nothing is required.
  const all = r.block?.gaps ?? r.report?.gaps ?? []
  const required = all.filter((g) => g.required)
  const gaps = (required.length ? required : all).map((g) => g.text)
  return [
    p.kind === 'goal' ? '调整目标：' + p.why : '',
    added.length ? '增加来源：' + added.join('、') : '',
    p.kind === 'sources' && gaps.length ? '只补：' + gaps.join('、') : '',
  ]
    .filter(Boolean)
    .join('；')
    .slice(0, 900)
}

/** Applies a confirmed revision in place. Callers check proposalProblem first. */
export function applyAmendment(r: Research, now: number) {
  const problem = proposalProblem(r)
  if (problem) throw Error(problem)
  const p = r.proposal!
  const text = amendmentText(r)
  const version = (r.amendments?.length ?? 0) + 2
  r.amendments = [...(r.amendments ?? []), { at: now, kind: p.kind, text }].slice(-20)
  r.plan = p.plan
  if (r.report) r.superseded = r.report
  r.report = null
  r.draft = null
  delete r.block
  delete r.proposal
  r.phase = 'checking'
  r.chat = [...r.chat, { who: '你' as const, text: '确认约定修订：' + text }].slice(-100)
  r.log = [...r.log, '你确认约定修订 v' + version + '：' + text].slice(-60)
}
