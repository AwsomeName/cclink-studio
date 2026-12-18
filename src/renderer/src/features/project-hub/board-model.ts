import type { HubOverview, HubProject, HubChange } from '@shared/project-hub'

const norm = (name: string) => name.toLowerCase().replace(/[-_\s]/g, '')
const stages = /^(?:#{1,5})\s+(.+)$/
const tasks = /^(?:[-*+] |\d+[.、] )\s*(?:\[([ xX])\]\s*)?(.+)$/
function plain(line: string): string {
  return line
    .replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .trim()
}
export function journalFacts(text: string) {
  const done: string[] = [],
    todo: string[] = [],
    progress: string[] = []
  let section = '',
    code = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(```|~~~)/.test(line)) {
      code = !code
      continue
    }
    if (code) continue
    if (/^用户现在可以/.test(line)) {
      const result = plain(line.split(/[；。]/)[0])
      if (!/尚未|未通过|待验收|不能|暂不|未完成/.test(result)) done.push(result.split('，')[0])
      const pending = line.match(/(?:；但|，但)([^，。；]*(?:待验收|尚缺|仍需|尚未)[^，。；]*)/)
      if (pending) todo.push(plain(pending[1]))
    }
    const header = stages.exec(line)
    if (header) {
      if (/^### /.test(line) && /进度|进展|推进/.test(section)) progress.push(plain(header[1]))
      else section = header[1]
      continue
    }
    const task = tasks.exec(line)
    if (task) {
      const body = plain(task[2])
      if (task[1]) {
        ;(task[1] === ' ' ? todo : done).push(body)
        continue
      }
      if (/待办|下一步|下周关注|未完成|后续计划|未关闭事项/.test(section)) todo.push(body)
      else if (
        /已完成|完成事项|完成情况/.test(section) &&
        !/(待验证|未通过|待验收|尚未)/.test(body)
      )
        done.push(body)
      else if (/进展|进度|推进/.test(section)) progress.push(body)
      continue
    }
    if (line.startsWith('|') && /进度|进展|推进/.test(section)) {
      const [item, ...values] = line.slice(1).split('|').map(plain)
      const value = values.filter(Boolean).join(' · ')
      if (item && value && !/^(-+|方向|任务|事项|项目|模块|功能)$/.test(item))
        progress.push(item + ' · ' + value)
    }
  }
  return { done, todo, progress }
}
function excerpt(text: string) {
  const first =
    plain(text)
      .split(/[。\n]/)
      .find((t) => t.trim().length > 4) ?? plain(text)
  return first.length > 80 ? first.slice(0, 79) + '…' : first
}
export function diaryTitle(body: string, day: string) {
  const name = plain(body.match(/^# (.+)/m)?.[1] ?? '')
    .replaceAll(day, '')
    .replace(/^[｜ ·—：]+|[｜ ·—：]+$/g, '')
  const sub = body.match(/^### (.+)$/m)?.[1]
  if (!name || /研发记录$|研发日记$/.test(name)) {
    const table = body.match(/^\|\s*([^|\n]+?)\s*\|/gm)?.[2]
    return sub ? plain(sub) : table ? plain(table.replaceAll('|', '')) : name || '研发记录'
  }
  return name.replace(/研发记录\s*｜\s*（(.+)）/, '· $1')
}
export function relatedChanges(data: HubOverview, id: string) {
  return data.changes.filter((c) => c.projects.includes(id))
}
export function openChange(c: HubChange): boolean {
  return c.status !== 'closed' && c.status !== 'cancelled'
}
export function projectCards(data: HubOverview) {
  const cards = data.catalog?.cards ?? []
  const dirs = new Set(
    data.files.filter((f) => f.startsWith('journals/')).map((f) => f.split('/')[1]),
  )
  const rank = (p: HubProject) => {
    const i = cards.findIndex((c) => c.id === p.id)
    return i < 0 ? Infinity : i
  }
  return [...data.projects]
    .sort((a, b) => rank(a) - rank(b))
    .map((p) => {
      const profile = cards.find((c) => c.id === p.id)
      const journal =
        profile?.journal ??
        [...dirs].find((dir) =>
          [p.id, p.id.replace(/-app$/, ''), p.repo?.split('/')[1] ?? ''].some(
            (key) => norm(key) === norm(dir),
          ),
        )
      const repo = p.repo
      const history =
        repo && repo === data.repository && data.hubHistory?.repo === repo
          ? data.hubHistory
          : undefined
      const journalName =
        journal &&
        data.documents['journals/' + journal + '/README.md']?.match(/^# +(.+?) *研发日记\s*$/m)?.[1]
      const name =
        profile?.name ??
        (journalName && norm(journalName) === norm(p.id)
          ? journalName
          : journal && norm(journal) === norm(p.id)
            ? journal
            : p.id)
      const commits =
        history?.commits.map((c) => ({ ...c, summary: profile?.captions?.[c.sha] ?? c.title })) ??
        []
      const description = profile?.description ?? p.scope.split(/[。；]/)[0]
      const self =
        !!p.repo &&
        (p.repo === (data.repository ?? data.catalog?.repository) ||
          (!data.repository && p.state === 'active' && /项目登记/.test(p.scope)))
      return {
        ...p,
        name,
        description,
        journal,
        repo,
        self,
        history,
        commits,
        cover: profile?.cover ?? (self ? 'layers' : undefined),
        index: data.projects.indexOf(p),
        archived: p.archived ?? profile?.archived ?? false,
      }
    })
}
export type BoardCard = ReturnType<typeof projectCards>[number]
export function projectContent(p: BoardCard, data: HubOverview) {
  const folder = p.journal ? 'journals/' + p.journal + '/' : ''
  const journalPaths = folder ? data.files.filter((f) => f.startsWith(folder)) : []
  const logs = journalPaths
    .flatMap((path) => {
      const day = path.match(
        /^journals\/[^/]+\/(\d{4}-\d{2}-\d{2})\/(?:研发记录|研发日记)\.md$/,
      )?.[1]
      if (!day) return []
      return [{ day, path, title: diaryTitle(data.documents[path] ?? '', day) }]
    })
    .sort((a, b) => b.day.localeCompare(a.day))
  const changes = relatedChanges(data, p.id)
  const contracts = new Set(changes.flatMap((c) => c.contracts))
  const files = data.files.filter(
    (f) =>
      f.startsWith('contracts/' + p.id + '/') ||
      contracts.has(f) ||
      f.startsWith('projects/' + p.id + '/') ||
      f.startsWith('knowledge/' + p.id + '/') ||
      f.startsWith('reports/' + p.id + '/') ||
      (p.self &&
        /^(knowledge\/|reports\/|journals\/|README\.md|projects\/registry\.json)/.test(f)) ||
      (folder && f.startsWith(folder) && !logs.some((l) => l.path === f)),
  )
  const posts = data.posts.filter(
    (r) =>
      (folder && r.path.startsWith(folder)) ||
      r.path.startsWith(p.id + ':') ||
      r.path.startsWith('projects/' + p.id + '/'),
  )
  const latest = logs[0]
  const facts = journalFacts(latest ? (data.documents[latest.path] ?? '') : '')
  const mine = changes.filter((c) => c.owner === p.id)
  const done = mine.filter((c) => c.status === 'closed' && c.result).map((c) => excerpt(c.result))
  const pending = mine
    .filter(openChange)
    .map((c) => c.result.split(/[。\n]/).find((s) => /待|尚未|仍需/.test(s)) ?? c.goal)
  return {
    logs,
    files,
    changes,
    posts,
    latest,
    progress: [
      ...mine.filter(openChange).map((c) => excerpt(c.result || c.goal)),
      ...facts.progress,
    ],
    done: [...facts.done, ...done],
    todo: [...pending, ...facts.todo],
  }
}
export function dateTime(value: string | number) {
  return new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(new Date(value))
}
