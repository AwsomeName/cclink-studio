import type { Member, Research } from './research-model'

export type ProjectCategory =
  | { kind: 'all' | 'service' | 'other' }
  | { kind: 'product'; id?: string }

export function projectGroups(
  r: Research,
  category: ProjectCategory,
  search: string,
  hidden: (p: Member) => boolean,
) {
  const query = search.trim().toLowerCase()
  const memberships = new Map<Member, Research['groups']>()
  if (query || category.kind === 'product' || category.kind === 'other') {
    for (const group of r.groups) {
      for (const member of group.members) {
        const list = memberships.get(member)
        if (list) list.push(group)
        else memberships.set(member, [group])
      }
    }
  }
  // Iterate registry entries once. A service may belong to several products.
  const matches = r.projects.filter((p) => {
    const service = p.status?.kind === 'service'
    if (category.kind === 'service' && !service) return false
    if (category.kind === 'other' && service) return false
    const products = memberships.get(p) ?? []
    if (category.kind === 'other' && products.length) return false
    if (category.kind === 'product' && !products.some((g) => !category.id || g.id === category.id))
      return false
    if (!query) return true
    return [
      p.id,
      p.repo,
      p.name,
      p.description,
      p.scope,
      p.next,
      p.version,
      p.audience,
      ...products.flatMap((g) => [g.id, g.name]),
      ...p.channels.flatMap((x) => [x.scope, x.version]),
      ...p.recent.map((i) => i.title),
      ...p.risk.map((i) => i.title),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query)
  })
  if (query) matches.sort((a, b) => Number(b.id === query) - Number(a.id === query))
  const all = matches.filter((p) => !hidden(p))
  return {
    all,
    todo: all.filter((p) => p.todo.length),
    risk: all.filter((p) => p.risk.length),
    archived: matches.filter((p) => p.archived),
    hidden: matches.filter((p) => !p.archived && hidden(p)),
  }
}
