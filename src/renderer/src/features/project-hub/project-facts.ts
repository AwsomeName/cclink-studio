import type { HubOverview } from '@shared/project-hub'
import { type BoardCard, type projectContent } from './board-model'
import type { Profile } from './research-model'

export interface Entry {
  title: string
  source: string
  note?: string
  id?: string
  evidence?: string[]
  change?: string
  status?: Profile['work'][number]['status']
  priority?: string
  kind?: string
}

export function sectionText(body: string, section: string) {
  const lines: string[] = []
  let inside = false
  for (const line of body.split(/\r?\n/)) {
    if (/^##\s/.test(line)) {
      if (inside) break
      inside = line.slice(2).trim() === section
    } else if (inside) lines.push(line)
  }
  return lines.join('\n').trim()
}

function field(body: string, name: string) {
  return body
    .split(/\r?\n/)
    .map((line) => line.replace(/[*`]/g, '').replace(/^[- ]+/, ''))
    .find((line) => line.startsWith(name + '：') || line.startsWith(name + ':'))
    ?.slice(name.length + 1)
    .trim()
}
export function changeDay(id: string) {
  return id.slice(4, 12).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
}
// Array order breaks same-day ties. Keep missing evidence in the chronology so
// an earlier result never becomes current just because a later report was omitted.
export function latestTests(tests: Profile['tests']) {
  const latest = new Map<string, Profile['tests'][number]>()
  for (const test of tests)
    if ((latest.get(test.item)?.date ?? '') <= test.date) latest.set(test.item, test)
  return latest
}
export function projectFacts(
  data: HubOverview,
  p: BoardCard,
  content: ReturnType<typeof projectContent>,
  status?: Profile,
) {
  const path = 'projects/' + p.id + '/'
  const profilePath = path + 'status.json'
  const readme = data.documents[path + 'README.md'] ?? ''
  const daily = content.files
    .filter((f) => f.startsWith('reports/' + p.id + '/') && f.endsWith('.md'))
    .map((path) => ({
      path,
      day: path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
      title: path.split('/').at(-1)!.replace(/\.md$/, ''),
    }))
  const reports = [...daily, ...content.logs].sort(
    (a, b) => b.day.localeCompare(a.day) || a.path.localeCompare(b.path),
  )
  // The registry and a project's work list are the only owners of identity and counts.
  // Historical reports and cross-project changes remain available under activity.
  const tasks = [...(status?.work ?? [])].sort((a, b) => a.priority.localeCompare(b.priority))
  const tests = latestTests(status?.tests ?? [])
  const done: Entry[] = [],
    todo: Entry[] = [],
    risk: Entry[] = []
  for (const w of tasks) {
    const row = {
      id: w.id,
      title: w.title,
      source: profilePath,
      note: w.next ?? undefined,
      evidence: w.evidence,
      change: w.change,
      status: w.status,
      priority: w.priority,
      kind: { issue: '问题', debt: '技术债', milestone: '里程碑', task: '工作' }[w.kind],
    }
    if (w.status === 'verified') done.push(row)
    else todo.push(row)
    const last = tests.get(w.id)
    if (
      w.status === 'blocked' ||
      (w.status !== 'verified' && ['issue', 'debt'].includes(w.kind)) ||
      last?.result === 'fail'
    )
      risk.push(
        last?.result === 'fail'
          ? {
              ...row,
              note: [last.date + ' · ' + last.scope + ' · 未通过 · ' + last.summary, row.note]
                .filter(Boolean)
                .join(' · '),
              evidence: [...new Set([...last.evidence, ...row.evidence])],
            }
          : row,
      )
  }
  const commits = [...p.commits]
  if (status?.commit) {
    for (const c of [status.commit, ...status.previousCommits])
      if (!commits.some((x) => x.sha === c.sha))
        commits.push({ sha: c.sha, date: c.date, title: c.subject, summary: c.subject })
  }
  const releases = [...(status?.releases ?? [])].filter((r) => r.evidence.length).reverse()
  const channels = [...new Map((status?.releases ?? []).map((r) => [r.scope, r])).values()]
  const intro = sectionText(readme, '项目介绍')
  // A failed JSON read cannot establish that a newer profile omitted these keys.
  const legacyIntro = !status && data.files.includes(profilePath) ? '' : intro
  const description =
    intro
      .split('\n')
      .map((v) => v.trim())
      .find((v) => v && !/^(?:当前版本|目标用户|使用者)[:：]|^\[/.test(v)) ?? p.scope
  return {
    description: description === status?.summary ? p.scope : description,
    tasks,
    awaitingAcceptance: todo.filter((w) => w.status === 'done').length,
    tests,
    commits,
    reports,
    releases,
    channels: channels.filter((r) => r.evidence.length),
    pendingChannels: channels.filter((r) => !r.evidence.length).map((r) => r.scope),
    readme,
    updated: status?.updated,
    version:
      status?.developmentVersion === undefined
        ? field(legacyIntro, '当前版本')
        : status.developmentVersion,
    audience:
      status?.audience === undefined
        ? field(legacyIntro, '目标用户') || field(legacyIntro, '使用者')
        : status.audience,
    recent: status ? [{ title: status.summary, source: profilePath }] : [],
    done,
    todo,
    risk,
  }
}
