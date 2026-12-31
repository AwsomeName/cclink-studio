import { z } from 'zod'
import { parsePlanItem, parseProjectHome, type ProjectHome } from './project-home-v2'

export type PlanStage = ProjectHome['plans'][number]
export type PlanJob = Pick<PlanStage['jobs'][number], 'text' | 'done'>
export type StageDraft = Pick<PlanStage, 'date' | 'acceptance'> & { jobs: PlanJob[] }

function itemText(job: PlanJob) {
  return (job.done ? '- [x] ' : '- [ ] ') + job.text
}
export function jobsToText(jobs: PlanJob[]) {
  return jobs.map(itemText).join('\n')
}
export function textToJobs(value: string): PlanJob[] {
  return value.split(/\r?\n/).flatMap((line) => {
    const text = line.trim()
    if (!text || /^[-*·](?: +\[[xX ]\])?$/.test(text)) return []
    return /^[-*·] /.test(text) ? [parsePlanItem(text.slice(2))] : [{ text, done: false }]
  })
}

function same(a: PlanJob, b: PlanJob) {
  return a.text === b.text && a.done === b.done
}
function matches(stage: PlanStage | undefined, draft: StageDraft) {
  return (
    stage &&
    stage.date === draft.date &&
    stage.acceptance === draft.acceptance &&
    stage.jobs.length === draft.jobs.length &&
    stage.jobs.every((job, i) => same(job, draft.jobs[i]))
  )
}
function locate(raw: string, stage: PlanStage) {
  const found = parseProjectHome(raw).plans.find((p) => p.line === stage.line)
  if (
    !found ||
    found.heading !== stage.heading ||
    found.name !== stage.name ||
    !matches(found, stage) ||
    found.acceptanceLine !== stage.acceptanceLine ||
    found.jobs.some(
      (job, i) => job.line !== stage.jobs[i].line || found.jobLines[i] !== stage.jobLines[i],
    )
  )
    throw Error('计划已变化，请刷新后重试')
  // Keep each original line terminator attached, including a missing final newline.
  return raw.split(/(?<=\n)/)
}
function verify(content: string, stage: PlanStage, draft: StageDraft) {
  const result = parseProjectHome(content).plans.find((p) => p.name === stage.name)
  if (!matches(result, draft) || result?.current !== stage.current)
    throw Error('写回结果与计划不一致，请核对格式')
  return content
}

export function toggleJob(
  raw: string,
  stage: PlanStage,
  job: PlanStage['jobs'][number],
  done: boolean,
) {
  const lines = locate(raw, stage)
  const index = stage.jobs.findIndex((j) => j.line === job.line && same(j, job))
  if (index < 0) throw Error('事项已变化，请刷新后重试')
  if (job.done === done) return raw
  const row = lines[job.line - 1]
  lines[job.line - 1] = row.replace(
    /^(\s*- )(?:\[[xX ]\] )?/,
    (_, prefix: string) => prefix + (done ? '[x] ' : '[ ] '),
  )
  const jobs = stage.jobs.map((j, i) => (i === index ? { ...j, done } : j))
  return verify(lines.join(''), stage, { ...stage, jobs })
}

export function editStage(raw: string, stage: PlanStage, draft: StageDraft) {
  const lines = locate(raw, stage)
  const date = draft.date.trim()
  if (date !== '待排期' && !z.iso.date().safeParse(date).success)
    throw Error('日期请用 YYYY-MM-DD 或待排期')
  const acceptance = draft.acceptance.trim().replace(/[ \t]*[\r\n]+[ \t]*/g, ' ')
  if (!acceptance) throw Error('请填写验收标准')
  const jobs = draft.jobs
    .map(({ text, done }) => ({ text: text.trim(), done }))
    .filter((j) => j.text)
  if (!jobs.length && stage.jobs.length) throw Error('至少保留一条计划事项')
  if (jobs.some((j) => /[\r\n]/.test(j.text))) throw Error('每条事项请写在一行')
  if (date !== stage.date)
    lines[stage.line - 1] = lines[stage.line - 1].replace(stage.date, () => date)
  if (acceptance !== stage.acceptance) {
    const i = stage.acceptanceLine - 1
    lines[i] = lines[i].replace(
      /^(\s*\*\*验收\*\*\s*).*?(\s*)$/,
      (_, prefix: string, end: string) => prefix + acceptance + end,
    )
  }
  for (const [index, original] of stage.jobs.entries()) {
    const i = original.line - 1
    const job = jobs[index]
    if (!job) lines[i] = ''
    else if (!same(job, original))
      lines[i] = lines[i].replace(/^(\s*)-.*/, (_, indent: string) => indent + itemText(job))
  }
  if (jobs.length > stage.jobs.length) {
    const last = stage.jobs.at(-1)
    const i = (last?.line ?? stage.line) - 1
    const indent = lines[(last?.line ?? stage.acceptanceLine) - 1].match(/^\s*/)?.[0] ?? ''
    const eol = lines[i].match(/\r?\n$/)?.[0] ?? raw.match(/\r?\n/)![0]
    const extra = jobs
      .slice(stage.jobs.length)
      .map((job) => indent + itemText(job))
      .join(eol)
    lines[i] += lines[i].endsWith('\n') ? extra + eol : eol + extra
  }
  let content = lines.join('')
  if (!raw.endsWith('\n')) content = content.replace(/\r?\n$/, '')
  return verify(content, stage, { jobs, date, acceptance })
}
