import { phaseNames, readProjectHome, type ProjectHome } from '@shared/project-home-v2'
import { latestTests, projectFacts } from './project-facts'
import { z } from 'zod'
import { hubRepo, type HubOverview } from '@shared/project-hub'
import { dateTime, diaryTitle, projectCards, projectContent } from './board-model'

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
const phases = phaseNames
const commit = z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/), date: day, subject: text })
const delivery = z.object({ version: text, date: day, scope: text, evidence: refs.min(1) })
const rollout = delivery.extend({ status: z.enum(['published', 'withdrawn', 'unpublished']) })
const release = delivery.extend({ status: z.enum(['published', 'withdrawn']), summary: text })
export const deliveryLabels = { published: '已上线', withdrawn: '已撤回', unpublished: '未上线' }
const testResult = z.enum(['pass', 'partial', 'fail'])
// A null result exists only in the view, never in the input schema.
export const testLabels = { pass: '通过', fail: '未通过', partial: '部分通过' }
const common = {
  reviewed: day.nullish(),
  phase: z
    .enum(['unknown', 'research', 'design', 'development', 'testing', 'launch', 'maintenance'])
    .default('unknown'),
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
      result: testResult.transform((result): typeof result | null => result),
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
  features: z.array(
    item.extend({
      rollout: rollout.nullish(),
      need: id,
      projects: z.array(id).min(1),
      acceptance: text,
    }),
  ),
})
const profile = z.object({
  ...common,
  kind: z.enum(['app', 'service', 'library', 'tool', 'other']),
  commit: commit.nullable(),
  previousCommits: z.array(commit).max(9).default([]),
  developmentVersion: text.nullish(),
  audience: text.nullish(),
  releases: z.array(release).default([]),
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
export type Profile = z.infer<typeof profile>
type Product = z.infer<typeof product>
export const stages = {
  unknown: '待确认',
  planned: '已计划',
  doing: '进行中',
  blocked: '阻塞',
  done: '已实现待验收',
  verified: '已验证',
}
export const changePath = (key: string) => 'changes/' + key + '.json'
// The Hub publishes the navigation target. No marketing data is fetched during refresh.
export function marketingRepository(data: HubOverview) {
  const body = data.documents['publishing/README.md'] ?? ''
  for (const [, repo] of body.matchAll(
    /\[[^\]\n]*宣发[^\]\n]*\]\(https:\/\/github\.com\/([^)\s]+)\)/g,
  )) {
    if (
      hubRepo.safeParse(repo).success &&
      repo !== data.repository &&
      data.projects.some((p) => p.repo === repo)
    )
      return repo
  }
}
const dulyParsedChange = (data: HubOverview, path: string) =>
  data.changes.some((c) => path === changePath(c.id))
export function safeEvidence(data: HubOverview, path: string) {
  if (
    path.startsWith('/') ||
    path.split('/').includes('..') ||
    path.endsWith('/status.json') ||
    /[\\\x00-\x1f]/.test(path)
  )
    return false
  if (data.files.includes(path))
    return !!data.documents[path]?.trim() || dulyParsedChange(data, path)
  const m = path.match(
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:commit\/[a-f0-9]{40}|blob\/[a-f0-9]{40}\/[^?#\s]+)(?:#L\d+(?:-L\d+)?)?$/,
  )
  return !!m && !/%(?:2e|2f|5c)/i.test(path) && data.projects.some((p) => p.repo === m[1])
}
function validStatus(d: HubOverview, s: Profile | Product) {
  const items = 'work' in s ? s.work : s.features
  const registered = (key: string) => d.projects.some((p) => p.id === key)
  const exists = (key: string) => items.some((i) => i.id === key)
  const valid = (r: string) => safeEvidence(d, r)
  const unique = (a: { id: string }[]) => new Set(a.map((i) => i.id)).size === a.length
  if (
    (s.reviewed && s.reviewed > s.updated) ||
    !unique(items) ||
    !unique(s.tests) ||
    s.tests.some((t) => !exists(t.item) || t.date > s.updated || !t.evidence.every(valid))
  )
    return false
  if ('work' in s) {
    if (
      !registered(s.id) ||
      !unique(s.decisions) ||
      (!s.commit && s.previousCommits.length > 0) ||
      ((s.commit !== null || s.previousCommits.length > 0) &&
        !d.projects.find((p) => p.id === s.id)?.repo) ||
      s.releases.some(
        (r, i) =>
          r.date > s.updated ||
          (i > 0 && r.date < s.releases[i - 1].date) ||
          !r.evidence.every(valid),
      ) ||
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
        (f.rollout && (f.rollout.date > s.updated || !f.rollout.evidence.every(valid))) ||
        new Set(f.projects).size !== f.projects.length ||
        !s.needs.some((n) => n.id === f.need) ||
        !f.projects.every((p) => s.projects.includes(p)),
    )
  )
    return false
  const latest = latestTests(s.tests)
  return items.every((i) => {
    if (
      !i.evidence.every(valid) ||
      (['verified', 'doing', 'done'].includes(i.status) && !i.evidence.length)
    )
      return false
    if (i.status !== 'verified') return !!i.next
    const test = latest.get(i.id)
    return test?.result === 'pass' && i.next === null
  })
}
// An omitted blob is not proof of a claim, and should not hide unrelated membership.
function handleUnloadedEvidence(d: HubOverview, s: Profile | Product, issues: string[]) {
  const source = ('work' in s ? 'projects/' : 'products/') + s.id
  const unavailable = (refs: string[]) => {
    let missing = false
    for (const path of refs) {
      // Leave malformed or external references for strict validation. An allowed
      // relative path may be outside the text preview inventory (e.g. an attachment).
      if (
        /[:\\\x00-\x1f]/.test(path) ||
        path.split('/').some((v) => !v || v.startsWith('.')) ||
        path.endsWith('/status.json') ||
        dulyParsedChange(d, path) ||
        d.documents[path]?.trim()
      )
        continue
      const reason =
        d.documents[path] !== undefined
          ? '依据为空'
          : d.files.includes(path)
            ? '依据未加载'
            : '依据缺失或不在预览范围'
      issues.push(source + ' · ' + path + ' ' + reason + '，相关状态待核实')
      missing = true
    }
    return missing
  }
  const last = latestTests(s.tests)
  // Keep chronological positions. Dropping the last test would revive an older result.
  for (const t of s.tests) {
    if (!unavailable(t.evidence)) continue
    t.result = null
    t.summary = '测试依据缺失或未加载，待核实'
    t.evidence = []
  }
  for (const row of 'work' in s ? s.work : s.features) {
    const missingEvidence = unavailable(row.evidence)
    if (missingEvidence) row.evidence = []
    if (
      (missingEvidence && ['doing', 'done', 'verified'].includes(row.status)) ||
      (row.status === 'verified' && last.get(row.id)?.result === null)
    ) {
      row.status = 'unknown'
      row.next ??= '依据缺失或未加载，待核实'
    }
    if ('rollout' in row && row.rollout && unavailable(row.rollout.evidence)) row.rollout = null
  }
  if ('work' in s) {
    for (const w of s.work) if (w.change && unavailable([changePath(w.change)])) delete w.change
    s.decisions = s.decisions.filter((x) => !unavailable(x.evidence))
    s.dependencies = s.dependencies.filter(
      (x) => !unavailable(x.contract ? [x.contract, ...x.evidence] : x.evidence),
    )
    const latest = new Map(s.releases.map((r) => [r.scope, r]))
    // Preserve past events but never infer availability from an older release.
    s.releases = s.releases.filter((r) => {
      if (!unavailable(r.evidence)) return true
      if (latest.get(r.scope) !== r) return false
      r.evidence = []
      return true
    })
  }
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
    if (root === 'projects' && d.files.includes('projects/' + key + '/STUDIO_HOME.md')) continue
    try {
      const s = schema.parse(JSON.parse(d.documents[path]))
      handleUnloadedEvidence(d, s, issues)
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
export function reviewLabel(reviewed?: string | null, now = Date.now()) {
  if (!reviewed) return '待项目核实'
  const days = (Date.parse(dateTime(now).slice(0, 10)) - Date.parse(reviewed)) / 86400000
  return '核实于 ' + reviewed + (days > 30 ? ' · 建议复核' : '')
}
function phaseLabel(status?: Profile | Product) {
  return status?.reviewed ? phases[status.phase] : phases.unknown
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
function profileFromHome(home: ProjectHome): Profile {
  const { meta } = home
  return {
    schema: 1,
    id: meta.project,
    name: home.title,
    kind: meta.kind ?? 'other',
    updated: meta.updated,
    reviewed: meta.reviewed,
    phase: home.phase,
    summary: home.info.get('当前重点') || home.summary,
    developmentVersion: meta.dev ?? null,
    audience: home.info.get('目标用户') ?? null,
    work: home.work,
    tests: home.tests,
    releases: home.releases,
    questions: [],
    commit: null,
    previousCommits: [],
    links: [],
    dependencies: [],
    decisions: [],
  }
}
export function buildResearch(data: HubOverview) {
  const issues: string[] = []
  const products = entries(data, 'products', product, issues)
  const profiles = entries(data, 'projects', profile, issues)
  for (const [key, p] of profiles) {
    for (const task of p.work) {
      if (!task.feature) continue
      const [group, feature, ...rest] = task.feature.split('/')
      if (
        rest.length ||
        !products.get(group)?.features.some((f) => f.id === feature && f.projects.includes(key))
      ) {
        issues.push('projects/' + key + '/status.json 功能引用无效，请核对产品成员及参与项目')
        delete task.feature
      }
    }
  }
  const cards = projectCards(data)
  const projects = cards.map((card) => {
    const path = 'projects/' + card.id + '/STUDIO_HOME.md'
    const source = data.files.includes(path) ? path : undefined
    const receipt = data.homeReceipts?.[card.id]
    let home: ProjectHome | undefined
    let homeError: string | undefined
    if (source) {
      const text = data.documents[source]
      const result = text
        ? readProjectHome(text, new Set(receipt?.evidence))
        : { error: '原文未载入' }
      if (!result.home) homeError = result.error
      else if (
        result.home.meta.project !== card.id ||
        (result.home.meta.repo && result.home.meta.repo !== card.repo)
      )
        homeError = '项目编号或仓库与登记不符'
      else if (!receipt && data.files.includes(path.replace('.md', '.receipt.json')))
        homeError = '汇报回执与原文不一致'
      else home = result.home
      if (homeError) issues.push(path + ' · ' + homeError)
      for (const warning of home?.warnings ?? []) issues.push(path + ' · ' + warning)
    }
    const status = home ? profileFromHome(home) : profiles.get(card.id)
    const p = {
      ...card,
      name: status?.name ?? card.name,
      home,
      homeError,
      source,
      receipt,
      profileError:
        !status && (!!source || data.files.includes('projects/' + card.id + '/status.json')),
    }
    const content = projectContent(p, data)
    if (status)
      content.files = [
        ...new Set([...content.files, ...status.links.filter((f) => data.files.includes(f))]),
      ]
    const own = content.changes.filter((c) => c.owner === p.id)
    const facts = projectFacts(data, p, content, status, source)
    if (home) {
      facts.description = home.summary
      if (home.events.length)
        facts.recent = home.events.map((e) => ({ title: e.title, source: path }))
    }
    const next = facts.tasks.find((w) => w.status !== 'verified')?.next ?? undefined
    const nextSource = next ? (source ?? 'projects/' + p.id + '/status.json') : undefined
    return {
      ...p,
      content,
      status,
      summary: status?.summary,
      next,
      nextSource,
      stage: phaseLabel(status),
      own,
      ...facts,
    }
  })
  const isService = (p: (typeof projects)[number]) => p.status?.kind === 'service'
  const services = projects.filter(isService)
  // Products and projects have separate ID namespaces. Only the Hub product
  // archive defines membership, including ordering and shared projects.
  const byId = new Map(projects.map((p) => [p.id, p]))
  const ordered = [...products.values()].sort((a, b) => a.id.localeCompare(b.id))
  const groups = ordered.map((status) => {
    const members = status.projects.map((id) => byId.get(id)!)
    const serviceIds = new Set(
      members
        .filter((p) => !p.archived)
        .flatMap(
          (p) =>
            p.status?.dependencies.filter((x) => x.status === 'confirmed').map((x) => x.project) ??
            [],
        ),
    )
    const related = services.filter(
      (p) => !p.archived && serviceIds.has(p.id) && !members.includes(p),
    )
    const apps = members.filter((p) => !isService(p))
    // Document directories may use a display name. They never create members.
    const dirs = new Set([status.name, ...apps.map((p) => p.journal)].filter(Boolean))
    const files = data.files.filter(
      (f) =>
        f.startsWith('products/' + status.id + '/') ||
        (f.startsWith('journals/') && dirs.has(f.split('/')[1])) ||
        (f.startsWith('knowledge/') && [status.id, status.name].includes(f.split('/')[1])),
    )
    const logs = readLogs(data, files)
    const research =
      files.find((p) => p.startsWith('knowledge/') && p.endsWith('/发布说明.md')) ??
      files
        .filter((p) => p.startsWith('knowledge/') && p.endsWith('.md'))
        .sort()
        .at(-1)
    const tests = latestTests(status.tests)
    const current = latestItem(status.features)
    const progress = current ? current.title + ' · ' + stages[current.status] : status.summary
    // The product summary describes its purpose. Only features report delivery progress.
    const featureProgress = current
      ? progress
      : status.reviewed
        ? '功能进度未登记'
        : '功能进度待核实'
    const next = current?.next ?? undefined
    const updated = status.updated
    const stage = phaseLabel(status)
    const readme = 'products/' + status.id + '/README.md'
    return {
      id: status.id,
      name: status.name,
      projects: status.projects,
      status,
      apps,
      tests,
      related,
      members,
      files,
      logs,
      stage,
      updated,
      progress,
      featureProgress,
      next,
      summary: status.summary,
      research,
      readme,
    }
  })
  for (const p of projects) {
    const sameName = groups.find((g) => g.name === p.name)
    if (sameName) p.name += sameName.id === p.id ? ' 项目' : ' · ' + p.id
  }
  const linkedChanges = new Set(
    projects
      .filter((p) => !p.archived)
      .flatMap((p) => p.tasks.flatMap((w) => (w.change ? [w.change] : []))),
  )
  // Count registry IDs once, independent of memberships and device preferences.
  const active = projects.filter((p) => !p.archived)
  const counts = {
    products: groups.length,
    registered: projects.length,
    profiles: active.filter((p) => p.status).length,
    archived: projects.length - active.length,
    services: active.filter(isService).length,
  }
  return {
    data,
    projects,
    groups,
    counts,
    services,
    linkedChanges,
    marketing: marketingRepository(data),
    issues: [...new Set(issues)],
  }
}
export type Research = ReturnType<typeof buildResearch>
export type Member = Research['projects'][number]
export type Family = Research['groups'][number]
export function simpleName(path: string) {
  return path.split('/').at(-1)?.replace(/\.md$/, '') ?? path
}

const labels: Record<string, string> = {
  home: '研发总览',
  journal: '项目',
  projects: '研发项目',
  products: '产品矩阵',
  daily: '研发日报',
  reporting: '每日汇报',
  plans: '研发计划',
  changes: '跨项目变更',
  contracts: '接口契约',
  knowledge: '研发知识库',
  repos: 'Git 仓库',
  history: 'Git 历史',
  marketing: '市场宣发',
}
export function pageName(r: Research, route: string) {
  const id = route.slice(route.indexOf(':') + 1)
  if (route.startsWith('product:')) return r.groups.find((g) => g.id === id)?.name ?? id
  if (route.startsWith('project:')) return r.projects.find((p) => p.id === id)?.name ?? id
  return labels[route] ?? simpleName(id)
}
