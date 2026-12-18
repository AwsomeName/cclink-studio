import type { HubOverview } from '@shared/project-hub'
import {
  dateTime,
  journalFacts,
  openChange,
  type BoardCard,
  type projectContent,
} from './board-model'
import type { Profile } from './research-model'

export interface Entry {
  title: string
  source: string
  note?: string
  id?: string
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
const firstSentence = (s: string) =>
  s
    .split(/[。；\n]/)
    .find((t) => t.trim())
    ?.trim() ?? s
const riskSignal = /阻塞|未达标|未通过|不通过|登录失效|登录无效|失败待|残余风险/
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
  const records = reports.filter((x) => x.day && x.day === reports[0].day)
  const tasks = [...(status?.work ?? [])].sort((a, b) => a.priority.localeCompare(b.priority))
  const done: Entry[] = [],
    todo: Entry[] = [],
    risk: Entry[] = [],
    recent: Entry[] = []
  const tests = new Map<string, NonNullable<typeof status>['tests'][number]>()
  for (const t of status?.tests ?? [])
    if ((tests.get(t.item)?.date ?? '') <= t.date) tests.set(t.item, t)
  const commit = status?.commit
  const commits = commit
    ? [{ sha: commit.sha, date: commit.date, title: commit.subject, summary: commit.subject }]
    : p.commits
  if (status) recent.push({ title: status.summary, source: profilePath })
  for (const w of tasks) {
    const row = { id: w.id, title: w.title, source: profilePath, note: w.next ?? undefined }
    if (w.status === 'verified') done.push(row)
    else todo.push(row)
    const last = tests.get(w.id)
    if (
      w.status === 'blocked' ||
      (w.status !== 'verified' && ['issue', 'debt'].includes(w.kind)) ||
      last?.result === 'fail'
    )
      risk.push({ ...row, note: last?.result === 'fail' ? last.summary : (w.next ?? undefined) })
  }
  const signals: Entry[] = []
  for (const r of records) {
    const text = data.documents[r.path] ?? ''
    const facts = journalFacts(text)
    const summary = sectionText(text, '用户可见进展')
    const next = sectionText(text, '问题与下一步')
    const add = (target: Entry[], title: string) => target.push({ title, source: r.path })
    if (summary && !facts.progress.length) add(recent, firstSentence(summary))
    for (const title of facts.progress) add(recent, title)
    if (!summary && !facts.progress.length && r.title) add(recent, r.title)
    if (!tasks.length) {
      for (const title of facts.done) add(done, title)
      for (const title of facts.todo) add(todo, title)
      if (next && !facts.todo.length) add(todo, firstSentence(next))
      for (const title of [...facts.progress, ...facts.todo, next].filter(Boolean)) {
        const issue = title.split(/[。；\n]/).find((v) => riskSignal.test(v))
        if (issue) add(signals, issue)
      }
    }
  }
  const changes = content.changes.filter((c) => c.status !== 'cancelled')
  const own = changes.filter((c) => c.owner === p.id)
  const linked = new Set(tasks.map((w) => w.change))
  const newer: Entry[] = []
  for (const c of own) {
    const source = 'changes/' + c.id + '.json'
    const result = firstSentence(c.result || c.goal)
    const row = { source, title: result, note: c.id }
    if (changeDay(c.id) > (reports[0]?.day ?? '') && !status) newer.push(row)
    else recent.push(row)
    if (linked.has(c.id)) continue
    if (c.status === 'closed') done.push({ source, title: c.goal, id: c.id })
    if (openChange(c)) {
      const parts = c.result.split(/[。；\n]/)
      const next = parts.find((x) => /仍需|待验|待登录|尚未|未执行真实|登录无效/.test(x))
      todo.push({ source, id: c.id, title: c.goal, note: next || c.acceptance })
      const issue = parts.find((x) => riskSignal.test(x))
      if (issue) signals.push({ source, title: issue })
    }
  }
  recent.unshift(...newer)
  // Participation alone is not evidence of a project deliverable.
  for (const c of changes.filter((c) => c.owner !== p.id)) {
    const evidence = c.evidence[p.id]?.replace(/https?:\/\/\S+/g, '').replace(/^[\s。]+/, '')
    recent.push({
      source: 'changes/' + c.id + '.json',
      title: '参与变更 · ' + firstSentence(evidence || c.goal),
      note: c.id + ' · 牵头项目 ' + c.owner,
    })
  }
  risk.push(...signals)
  for (const c of commits.slice(0, 2))
    recent.push({ title: c.summary, source: commit ? profilePath : '', note: c.sha.slice(0, 8) })
  const unique = (items: Entry[]) => [
    ...new Map(items.map((x) => [x.id ? x.source + '#' + x.id : x.title, x])).values(),
  ]
  const dates = [
    status?.updated,
    reports[0]?.day,
    changes[0] && changeDay(changes[0].id),
    commits[0] && dateTime(commits[0].date).slice(0, 10),
  ]
    .filter(Boolean)
    .sort()
  const releases = reports.flatMap(({ path, day }) =>
    (data.documents[path] ?? '')
      .split(/\r?\n/)
      .filter((l) => /^[-*] \[v?\d[^\]]*\]\(https:\/\/github\.com\/.+\/releases\/tag\//.test(l))
      .map((line) => ({ path, day, title: line.slice(3, line.indexOf(']')) })),
  )
  return {
    tasks,
    tests,
    commits,
    reports,
    releases,
    readme,
    updated: dates.at(-1),
    version: p.history?.release?.tag || field(readme, '当前版本'),
    audience: field(readme, '目标用户') || field(readme, '使用者'),
    recent: unique(
      [...recent, ...done].map(({ title, source, note }) => ({ title, source, note })),
    ),
    done: unique(done),
    todo: unique(todo),
    risk: unique(risk),
  }
}
