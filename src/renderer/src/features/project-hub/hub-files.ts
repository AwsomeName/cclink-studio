import type { FileTreeNode } from '../../utils/workspace-tree'
import { changePath, type Member, type Research } from './research-model'
import { sectionText } from './project-facts'

export type SidebarMode = 'projects' | 'files' | 'search'
export type FileScope = 'current' | 'all'
export type MatchMode = 'both' | 'file' | 'text'
export type FileTarget = { path: string; section?: string; query?: string }
export type HubNode = FileTreeNode & { section?: string; children?: HubNode[]; label?: string }
export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const leaf = (path: string, label?: string, section?: string): HubNode => ({
  type: 'file',
  name: basename(path),
  path,
  label,
  section,
})

// A global file hit may belong to a different project than the last open page.
export function fileOwner(r: Research, path: string) {
  const [folder, id, name] = path.split('/')
  if (!name) return
  if (folder === 'products' && r.groups.some((g) => g.id === id)) return 'product:' + id
  if ((folder === 'reports' || folder === 'projects') && r.projects.some((p) => p.id === id))
    return 'project:' + id
}

// Only index the inventory from the current snapshot. Paths in evidence are not read requests.
export function repositoryTree(paths: string[]) {
  const roots: HubNode[] = []
  const folders = new Map<string, HubNode[]>()
  for (const path of [...paths].sort()) {
    let items = roots,
      prefix = ''
    for (const name of path.split('/').slice(0, -1)) {
      prefix = prefix ? prefix + '/' + name : name
      let children = folders.get(prefix)
      if (!children) {
        children = []
        folders.set(prefix, children)
        items.push({ name, type: 'directory', path: prefix, children })
      }
      items = children
    }
    items.push(leaf(path))
  }
  const order = (a: HubNode, b: HubNode) =>
    Number(a.type === 'file') - Number(b.type === 'file') || a.name.localeCompare(b.name)
  for (const list of folders.values()) list.sort(order)
  return roots.sort(order)
}

export function projectFiles(r: Research, p: Member) {
  const { files, documents } = r.data
  const inventory = new Set(files)
  const links = new Set([
    ...p.content.files,
    ...p.content.logs.map((x) => x.path),
    ...p.content.changes.map((c) => changePath(c.id)),
  ])
  const status = p.status
  if (status) {
    for (const d of status.dependencies) if (d.contract) links.add(d.contract)
    for (const row of [
      ...status.dependencies,
      ...status.work,
      ...status.releases,
      ...status.tests,
      ...status.decisions,
    ])
      for (const path of row.evidence) links.add(path)
  }
  const folders = new Set(
    [...links]
      .filter((x) => /^journals\/[^/]+\/README\.md$/.test(x) && inventory.has(x))
      .map((x) => x.split('/')[1]),
  )
  const products = new Set(r.groups.filter((g) => g.members.includes(p)).map((g) => g.id))
  const rows = files.filter(
    (x) =>
      links.has(x) ||
      (x.startsWith('journals/') && folders.has(x.split('/')[1])) ||
      (x.startsWith('products/') && products.has(x.split('/')[1])),
  )
  const readme = 'projects/' + p.id + '/README.md'
  const sections = (...titles: string[]) =>
    titles.filter((t) => sectionText(documents[readme] ?? '', t)).map((t) => leaf(readme, t, t))
  const groups: HubNode[] = []
  const used = new Set<string>()
  function add(name: string, children: HubNode[]) {
    if (!children.length) return
    children.forEach((c) => used.add(c.path))
    groups.push({ name, type: 'directory', path: 'group:' + name, children })
  }
  function take(prefix: string) {
    return rows
      .filter((x) => x.startsWith(prefix + '/') && !used.has(x))
      .sort((a, b) => b.localeCompare(a))
  }
  const dated = (x: string) => x.replace(/^\d{4}-(\d\d-\d\d)[-/]/, '$1 · ')
  add(
    '项目档案',
    take('projects/' + p.id)
      .reverse()
      .map((x) => leaf(x)),
  )
  add(
    '研发日报',
    take('reports').map((x) => leaf(x, dated(basename(x).replace(/\.md$/, '')))),
  )
  add(
    '研发日记',
    take('journals')
      .filter((x) => x.endsWith('.md') && !x.includes('/素材/') && !x.endsWith('/test.md'))
      .map((x) => leaf(x, dated(x.split('/').slice(2).join('/')))),
  )
  add('技术架构', sections('技术架构', '技术栈'))
  add(
    '接口契约',
    take('contracts').map((x) => leaf(x, x.slice(10))),
  )
  add(
    '跨项目变更',
    take('changes').map((x) => {
      const c = p.content.changes.find((item) => changePath(item.id) === x)
      return leaf(x, c ? c.id + ' · ' + c.goal : undefined)
    }),
  )
  add('测试与验收', sections('测试结果', '上线记录', '技术债务'))
  add('相关知识', [...sections('历史决策', '资料来源'), ...take('knowledge').map((x) => leaf(x))])
  add(
    '产品资料',
    take('products').map((x) => {
      const [, id, ...rest] = x.split('/')
      return leaf(x, (r.groups.find((g) => g.id === id)?.name ?? id) + ' / ' + rest.join('/'))
    }),
  )
  add(
    '附件与来源',
    rows.filter((x) => !used.has(x)).map((x) => leaf(x)),
  )
  return groups
}
export function searchSnapshot(
  paths: string[],
  documents: Record<string, string>,
  query: string,
  mode: MatchMode,
) {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits = []
  for (const path of paths) {
    const filename = mode !== 'text' && basename(path).toLowerCase().includes(q)
    const text = mode === 'file' ? '' : (documents[path] ?? '')
    const index = text.toLowerCase().indexOf(q)
    if (!filename && index < 0) continue
    const snippet =
      index < 0
        ? ''
        : text.slice(Math.max(0, index - 16), index + q.length + 44).replace(/\s+/g, ' ')
    hits.push({
      ...leaf(path),
      filename,
      snippet,
      line: index < 0 ? undefined : text.slice(0, index).split('\n').length,
    })
  }
  return hits.sort((a, b) => Number(b.filename) - Number(a.filename))
}

// Resolve Markdown links as inventory lookups, never as system paths or URLs.
export function linkedDocument(from: string, href: string, paths: string[]) {
  let link: string
  try {
    link = decodeURIComponent(href.split('#')[0])
  } catch {
    return
  }
  if (!link || link.startsWith('/') || /[\\:?]/.test(link)) return
  const parts = from.split('/').slice(0, -1)
  for (const item of link.split('/')) {
    if (!item || item === '.') continue
    if (item === '..') {
      if (!parts.pop()) return
    } else parts.push(item)
  }
  const path = parts.join('/')
  return paths.includes(path) ? path : undefined
}
