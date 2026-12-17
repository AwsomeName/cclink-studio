import { z } from 'zod'
import type { HubCatalog, HubOverview } from '@shared/project-hub'
import {
  dateTime,
  diaryTitle,
  journalFacts,
  openChange,
  projectCards,
  projectContent,
} from './board-model'

const id = z.string().regex(/^[a-z][a-z0-9-]{0,99}$/)
const text = z.string().trim().min(1).max(16000)
const refs = z.array(text).max(250)
const day = z.iso.date()
const item = z.object({
  id,
  title: text,
  status: z.enum(['unknown', 'planned', 'doing', 'blocked', 'done', 'verified']),
  next: text.nullable(),
  evidence: refs,
})
const common = {
  schema: z.literal(1),
  id,
  name: text,
  updated: day,
  summary: text,
  questions: refs,
  tests: z.array(
    z.object({
      id,
      item: id,
      date: day,
      scope: text,
      result: z.enum(['pass', 'partial', 'fail']),
      summary: text,
      evidence: refs.min(1),
    }),
  ),
}
const product = z.object({
  ...common,
  owner: id,
  projects: z.array(id).min(1),
  needs: z.array(
    z.object({ id, title: text, source: text, status: z.enum(['unknown', 'confirmed']) }),
  ),
  features: z.array(item.extend({ need: id, projects: z.array(id).min(1), acceptance: text })),
})
const profile = z.object({
  ...common,
  kind: z.enum(['app', 'service', 'library', 'tool', 'other']),
  commit: z
    .object({ sha: z.string().regex(/^[a-f0-9]{40}$/), date: day, subject: text })
    .nullable(),
  work: z.array(
    item.extend({
      priority: z.enum(['P0', 'P1', 'P2', 'P3']),
      kind: z.enum(['task', 'issue', 'milestone', 'debt']),
      feature: text.optional(),
      change: text.optional(),
    }),
  ),
  dependencies: z.array(
    z.object({
      project: id,
      type: z.enum(['runtime', 'build', 'data']),
      status: z.enum(['confirmed', 'planned', 'unknown']),
      contract: text.optional(),
      reason: text,
      evidence: refs,
    }),
  ),
  decisions: z.array(z.object({ id, date: day, summary: text, evidence: refs.min(1) })),
  links: refs,
})
type Profile = z.infer<typeof profile>
type Product = z.infer<typeof product>
type Group = NonNullable<HubCatalog['groups']>[number]
export const stages = {
  unknown: '待确认',
  planned: '已计划',
  doing: '进行中',
  blocked: '阻塞',
  done: '待验收',
  verified: '已验证',
}
export const changePath = (key: string) => 'changes/' + key + '.json'
const dulyParsedChange = (data: HubOverview, path: string) =>
  data.changes.some((c) => path === changePath(c.id))
export function safeEvidence(data: HubOverview, path: string) {
  if (path.startsWith('/') || path.split('/').includes('..') || path.endsWith('/status.json'))
    return false
  if (data.files.includes(path))
    return !!data.documents[path]?.trim() || dulyParsedChange(data, path)
  const m = path.match(
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:commit\/[a-f0-9]{40}|blob\/[a-f0-9]{40}\/[\w.\-\/\u4e00-\u9fff]+(?:#L\d+(?:-L\d+)?)?)$/,
  )
  return !!m && !path.split('/').includes('..') && data.projects.some((p) => p.repo === m[1])
}
function validStatus(d: HubOverview, s: Profile | Product) {
  const items = 'work' in s ? s.work : s.features
  const registered = (key: string) => d.projects.some((p) => p.id === key)
  const exists = (key: string) => items.some((i) => i.id === key)
  const valid = (r: string) => safeEvidence(d, r)
  const unique = (a: { id: string }[]) => new Set(a.map((i) => i.id)).size === a.length
  if (
    !unique(items) ||
    !unique(s.tests) ||
    s.tests.some((t) => !exists(t.item) || t.date > s.updated || !t.evidence.every(valid))
  )
    return false
  if ('work' in s) {
    if (
      !registered(s.id) ||
      !unique(s.decisions) ||
      (s.commit !== null && !d.projects.find((p) => p.id === s.id)?.repo) ||
      new Set(s.dependencies.map((dep) => dep.project + '/' + dep.type)).size !==
        s.dependencies.length ||
      s.decisions.some((c) => c.date > s.updated || !c.evidence.every(valid)) ||
      s.dependencies.some(
        (dep) =>
          !registered(dep.project) ||
          dep.project === s.id ||
          (dep.status === 'confirmed' && !dep.evidence.length) ||
          !dep.evidence.every(valid) ||
          (dep.contract &&
            (!dep.contract.startsWith('contracts/' + dep.project + '/') ||
              !d.files.includes(dep.contract))),
      )
    )
      return false
    if (
      s.work.some(
        (w) => w.change && !d.changes.some((c) => c.id === w.change && c.projects.includes(s.id)),
      )
    )
      return false
  } else if (
    new Set(s.projects).size !== s.projects.length ||
    !s.projects.includes(s.owner) ||
    !s.projects.every(registered) ||
    !unique(s.needs) ||
    s.features.some(
      (f) =>
        new Set(f.projects).size !== f.projects.length ||
        !s.needs.some((n) => n.id === f.need) ||
        !f.projects.every((p) => s.projects.includes(p)),
    )
  )
    return false
  return items.every((i) => {
    if (
      !i.evidence.every(valid) ||
      (['verified', 'doing', 'done'].includes(i.status) && !i.evidence.length)
    )
      return false
    if (i.status !== 'verified') return !!i.next
    const latest = s.tests
      .filter((t) => t.item === i.id)
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1)
    return latest?.result === 'pass' && i.next === null
  })
}
function entries<T extends Profile | Product>(
  d: HubOverview,
  root: string,
  schema: z.ZodType<T>,
  issues: string[],
) {
  const rows = new Map<string, T>()
  for (const path of d.files) {
    const [dir, key, file, ...rest] = path.split('/')
    if (dir !== root || file !== 'status.json' || rest.length) continue
    try {
      const s = schema.parse(JSON.parse(d.documents[path]))
      if (key !== s.id || !validStatus(d, s)) throw Error()
      rows.set(key, s)
    } catch {
      issues.push(path + ' 读取失败或状态与依据不一致，已排除该档案')
    }
  }
  return rows
}
const dateFrom = (path: string) => path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? ''
export const short = (v: string, n = 58) => (v.length > n ? v.slice(0, n - 1) + '…' : v)
function firstLine(v: string) {
  return (
    v
      .split(/\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 10 && !/^[#>|!*\[-]/.test(s)) ?? ''
  )
}
export function actionLine(v: string) {
  return v
    .split(/[。；\n]/)
    .reverse()
    .find((line) =>
      /仍需|待验|待登|登录无效|需复|待登录|未执行真实|尚未|未通过|待本人|待用户|待复测/.test(line),
    )
    ?.trim()
}
function latestItem(list: z.infer<typeof item>[]) {
  return (
    list.find((w) => w.status === 'blocked') ??
    list.find((w) => w.status === 'doing' || w.status === 'done') ??
    list.find((w) => w.status !== 'verified') ??
    list[0]
  )
}
function readLogs(data: HubOverview, files: string[]) {
  return files
    .filter((f) => /^journals\/[^/]+\/\d{4}-\d{2}-\d{2}\/研发(?:记录|日记)\.md$/.test(f))
    .map((path) => ({
      path,
      day: dateFrom(path),
      title: diaryTitle(data.documents[path] ?? '', dateFrom(path)),
    }))
    .sort((a, b) => b.day.localeCompare(a.day))
}
// Only archived documents without a product file are grouped here. They are never
// treated as formal membership, confirmed dependencies or verified deliveries.
function legacyGroups(data: HubOverview, cards: ReturnType<typeof projectCards>): Group[] {
  const groups: Group[] = []
  const dirs = new Set(
    data.files
      .filter((f) => f.startsWith('journals/') && f.endsWith('/研发记录.md'))
      .map((f) => f.split('/')[1]),
  )
  for (const journal of dirs) {
    const key = journal.split(/[- ]/)[0]
    const members = cards.filter(
      (p) =>
        !p.archived &&
        !p.self &&
        (p.journal === journal ||
          p.name.startsWith(key + ' ') ||
          p.id.startsWith(key.toLowerCase() + '-') ||
          p.scope.startsWith(key + ' i')),
    )
    groups.push({ id: key.toLowerCase(), name: key, journal, projects: members.map((x) => x.id) })
  }
  for (const dir of new Set(
    data.files
      .filter((f) => f.startsWith('knowledge/') && f.endsWith('/发布说明.md'))
      .map((f) => f.split('/')[1]),
  )) {
    if (!groups.some((g) => g.name === dir))
      groups.push({ id: dir, name: dir, projects: [], knowledge: dir })
  }
  return groups
}
export function buildResearch(data: HubOverview) {
  const issues: string[] = []
  const products = entries(data, 'products', product, issues)
  const profiles = entries(data, 'projects', profile, issues)
  for (const [key, p] of profiles) {
    if (
      p.work.some((w) => {
        if (!w.feature) return false
        const [group, feature, ...rest] = w.feature.split('/')
        return (
          rest.length > 0 ||
          !products.get(group)?.features.some((f) => f.id === feature && f.projects.includes(key))
        )
      })
    ) {
      issues.push('projects/' + key + '/status.json 功能引用无效，已排除该档案')
      profiles.delete(key)
    }
  }
  const cards = projectCards(data)
  const projects = cards.map((card) => {
    const status = profiles.get(card.id)
    const p = { ...card, name: status?.name ?? card.name }
    const content = projectContent(p, data)
    if (status)
      content.files = [
        ...new Set([...content.files, ...status.links.filter((f) => data.files.includes(f))]),
      ]
    const own = content.changes.filter((c) => c.owner === p.id)
    const pending = own.find(openChange)
    const current = latestItem(
      status?.work.slice().sort((a, b) => a.priority.localeCompare(b.priority)) ?? [],
    )
    const release = p.history?.release
    const latest = content.latest
    const facts = content.progress.find((l) => !/^https:/.test(l))
    const next = status
      ? (current?.next ?? status.questions[0] ?? pending?.acceptance)
      : ((pending && (actionLine(pending.result) || pending.acceptance)) ??
        content.todo[0] ??
        actionLine(own[0]?.result ?? ''))
    const nextSource = next
      ? status
        ? status.updated
        : pending
          ? pending.id
          : content.todo[0]
            ? latest?.day
            : own[0]?.id
      : undefined
    const summary =
      status?.summary ??
      (release ? '发布 ' + release.tag : own[0]?.result || facts || content.done[0] || p.scope)
    const stage = current
      ? stages[current.status]
      : status
        ? '已建档'
        : pending
          ? '待跟进'
          : p.state === 'reserved'
            ? '预留'
            : release
              ? '已发布'
              : latest
                ? '日记记录'
                : own.length
                  ? '有变更'
                  : '待建档'
    return { ...p, content, status, summary, next, nextSource, stage, own, release }
  })
  const isService = (p: (typeof projects)[number]) =>
    p.status
      ? p.status.kind === 'service'
      : (data.catalog?.services?.includes(p.id) ??
        (/-(cloud|account|ai)$/.test(p.id) || p.state === 'reserved'))
  const services = projects.filter(isService)
  const formal: Group[] = [...products.values()].map((p) => ({
    id: p.id,
    name: p.name,
    projects: p.projects,
  }))
  const fallback = (data.catalog?.groups ?? legacyGroups(data, cards)).filter(
    (g) =>
      !formal.some(
        (f) =>
          f.id === g.id ||
          f.name === g.name ||
          g.projects.some((k) => f.projects.includes(k) && !services.some((p) => p.id === k)),
      ),
  )
  const groups = [...formal, ...fallback].map((g) => {
    const status = products.get(g.id)
    const members = projects.filter((p) => g.projects.includes(p.id))
    const serviceIds = new Set([
      ...(g.services ?? []),
      ...members.flatMap((p) => p.status?.dependencies.map((x) => x.project) ?? []),
    ])
    const related = services.filter((p) => serviceIds.has(p.id) || g.projects.includes(p.id))
    const apps = members.filter((p) => !isService(p))
    const matching = data.catalog?.groups?.find((c) => c.id === g.id || c.name === g.name)
    const journal = g.journal ?? matching?.journal
    const knowledge = g.knowledge ?? matching?.knowledge
    const dirs = new Set([journal, ...apps.map((p) => p.journal)].filter(Boolean))
    const files = data.files.filter(
      (f) =>
        f.startsWith('products/' + g.id + '/') ||
        (f.startsWith('journals/') && dirs.has(f.split('/')[1])) ||
        (knowledge && f.startsWith('knowledge/' + knowledge + '/')),
    )
    const logs = readLogs(data, files)
    const recent = logs[0]
    const research =
      files.find((p) => p.endsWith('/发布说明.md')) ??
      files.find((p) => p.startsWith('knowledge/') && p.endsWith('.md'))
    const release = apps
      .filter((p) => p.release && !p.history?.error)
      .sort((a, b) => b.release!.date.localeCompare(a.release!.date))[0]
    const diary = recent ? (data.documents[recent.path] ?? '') : ''
    const facts = journalFacts(diary)
    const result = diary
      .split('\n')
      .filter((line) => /^\|/.test(line) && !line.includes('---'))
      .map((l) => l.split('|').map((t) => t.trim()))
      .filter((c) => c.length >= 4 && c[1] && !/^(方向|事项|项目|任务|功能)$/.test(c[1]))
    const row =
      result.find((r) => /不通过|未达标/.test(r[3])) ??
      result.filter((r) => /Build \d+/.test(r[1])).at(-1) ??
      result.at(-1)
    const tests =
      row?.[3]?.split(/[。；]/).find((s) => /低于.*(?:门槛|标准)/.test(s)) ??
      row?.[3]?.split(/[。；]/).find((s) => /未达标|未通过/.test(s))
    const topic = research
      ? data.documents[research]
          ?.split('\n')
          .find((v) => /型号|资料汇总/.test(v))
          ?.replace(/^[-* ]+/, '')
      : undefined
    const current = latestItem(status?.features ?? [])
    const latestRelease =
      !status && release && dateTime(release.release!.date).slice(0, 10) >= (recent?.day ?? '')
        ? release
        : undefined
    const progress = status
      ? current?.title || status.summary
      : latestRelease
        ? latestRelease.name + ' 发布 ' + latestRelease.release!.tag
        : (tests ? row?.[1] + ' · ' + tests : '') ||
          row?.[1] ||
          facts.progress[0] ||
          topic ||
          recent?.title ||
          apps[0]?.summary ||
          '暂无记录'
    const next = status
      ? (current?.next ?? status.questions[0])
      : apps.find((p) => p.own.some(openChange))?.next ||
        facts.todo[0] ||
        actionLine(row?.[3] ?? '') ||
        apps.find((p) => p.next)?.next
    const stage = current
      ? stages[current.status]
      : status
        ? '已建档'
        : latestRelease
          ? '版本发布'
          : research
            ? '技术调研'
            : tests
              ? '未达标'
              : row
                ? '验证记录'
                : recent
                  ? '研发日记'
                  : '资料归组'
    const updated =
      status?.updated ??
      (latestRelease
        ? dateTime(latestRelease.release!.date).slice(0, 10)
        : (recent?.day ?? dateFrom(research ?? '')))
    const readme = 'products/' + g.id + '/README.md'
    const summary =
      status?.summary ||
      firstLine(data.documents[readme] ?? '') ||
      apps.map((p) => p.description).join(' · ') ||
      firstLine(data.documents['journals/' + journal + '/README.md'] ?? '') ||
      (research
        ? research
            .split('/')
            .at(-2)
            ?.replace(/^\d{4}-\d{2}-\d{2}-/, '')
        : recent?.title) ||
      '尚未填写产品简介'
    return {
      ...g,
      status,
      apps,
      related,
      members,
      files,
      logs,
      stage,
      updated,
      progress,
      next,
      summary,
      research,
      latestRelease,
      readme,
      results: result,
    }
  })
  for (const p of projects) {
    if (groups.some((g) => g.name === p.name)) p.name = p.name + ' · ' + p.id
  }
  return { data, projects, groups, services, issues }
}
export type Research = ReturnType<typeof buildResearch>
export type Member = Research['projects'][number]
export type Family = Research['groups'][number]
export function simpleName(path: string) {
  return path.split('/').at(-1)?.replace(/\.md$/, '') ?? path
}
