import type { FixedSpaces } from '@shared/ipc/workspace-state'
import type { HomeLocation, WorkspaceHome } from '@shared/owner/affair'
import { workspaceRefLabel, type WorkspaceRef } from '@shared/workspace-ref'

// Where an affair shows up (ADR 0042; design: docs/design/owner-topbar-nav-2026-12-05). Every
// affair has exactly one home; older ones without a stored home read as My Space. A home only
// decides which project's 交办 lists it: it grants no access to any file.

export const PERSONAL_HOME: WorkspaceHome = { kind: 'personal' }

/** The stored home, or My Space for affairs created before homes existed. */
export const homeOf = (a: { workspaceHome?: WorkspaceHome }): WorkspaceHome =>
  a.workspaceHome ?? PERSONAL_HOME

const folderName = (path: string) => workspaceRefLabel({ kind: 'local', path })

/** The home a local folder stands for: My Space, the bound company, or the project itself. */
export function homeForPath(path: string, spaces: FixedSpaces | null): WorkspaceHome {
  if (spaces?.personal && path === spaces.personal.workspacePath) return PERSONAL_HOME
  if (spaces?.company && path === spaces.company.workspacePath)
    return { kind: 'company', projectId: spaces.company.projectId, label: folderName(path) }
  return { kind: 'local', path, projectId: null, label: folderName(path) }
}

/**
 * The default home when handing over work: the local project open in the top bar. Anything else
 * (a remote project, 未归档) falls back to My Space, with the reason shown next to the choice.
 */
export function defaultHome(
  active: WorkspaceRef,
  spaces: FixedSpaces | null,
): { home: WorkspaceHome; reason?: string } {
  if (active.kind === 'local') return { home: homeForPath(active.path, spaces) }
  return {
    home: PERSONAL_HOME,
    reason:
      active.kind === 'remote'
        ? '当前是远程项目，Bot 读不到，先归我的空间'
        : '当前未归档，先归我的空间',
  }
}

/**
 * Whether the affair belongs to the workspace open in the top bar. `at` is where the main process
 * found the home: a moved project follows its new path, a missing one matches no project (it
 * shows only in 全部交办). Before the check answers, the stored path decides.
 */
export function homeMatches(
  home: WorkspaceHome,
  active: WorkspaceRef,
  spaces: FixedSpaces | null,
  at?: HomeLocation,
): boolean {
  if (active.kind !== 'local') return false
  if (home.kind !== 'personal' && at) return at.status !== 'missing' && active.path === at.path
  switch (home.kind) {
    case 'personal':
      return !!spaces?.personal && active.path === spaces.personal.workspacePath
    case 'company':
      return (
        !!spaces?.company &&
        spaces.company.projectId === home.projectId &&
        active.path === spaces.company.workspacePath
      )
    case 'local':
      return active.path === home.path
  }
}

export function homeLabel(home: WorkspaceHome): string {
  switch (home.kind) {
    case 'personal':
      return '我的空间'
    case 'company':
      return home.label ? '我的公司 · ' + home.label : '我的公司'
    case 'local':
      return home.label ?? folderName(home.path)
  }
}

/** Stable key for a home, used by pickers. */
export function homeKey(home: WorkspaceHome): string {
  switch (home.kind) {
    case 'personal':
      return 'personal'
    case 'company':
      return 'company:' + home.projectId
    case 'local':
      return 'local:' + home.path
  }
}

/**
 * What the home picker offers: My Space, the bound company, the local projects open in the top
 * bar, then recently used local projects that are closed now. Remote projects are not offered:
 * Bot cannot read remote files yet.
 */
export function homeOptions(
  spaces: FixedSpaces | null,
  openProjectPaths: string[],
  current: WorkspaceHome,
  recentProjectPaths: string[] = [],
): WorkspaceHome[] {
  const options: WorkspaceHome[] = [PERSONAL_HOME]
  if (spaces?.company) options.push(homeForPath(spaces.company.workspacePath, spaces))
  for (const path of [...openProjectPaths, ...recentProjectPaths]) {
    const home = homeForPath(path, spaces)
    if (home.kind === 'local' && !options.some((o) => homeKey(o) === homeKey(home)))
      options.push(home)
  }
  if (!options.some((o) => homeKey(o) === homeKey(current))) options.push(current)
  return options
}

/** What the user sees for a home, given where the main process found it. */
export function homeTitle(home: WorkspaceHome, at?: HomeLocation): string {
  if (at?.status === 'missing') return '原项目找不到了 · ' + homeLabel(home)
  if (at?.status === 'moved' && at.path) return folderName(at.path)
  return homeLabel(home)
}

export type HomeGroup<T> = { key: string; title: string; missing: boolean; items: T[] }

/**
 * 全部交办 (ADR 0042 §3): every affair once, grouped by its home. My Space first, then the
 * company, then projects by name, and the ones whose project cannot be found last.
 */
export function homeGroups<T extends { id: string; workspaceHome?: WorkspaceHome }>(
  items: T[],
  locations: Record<string, HomeLocation>,
): HomeGroup<T>[] {
  const groups = new Map<string, HomeGroup<T> & { rank: number }>()
  for (const a of items) {
    const home = homeOf(a)
    const at = home.kind === 'personal' ? undefined : locations[a.id]
    const missing = at?.status === 'missing'
    const key = missing ? 'missing:' + homeKey(home) : homeKey(home)
    let group = groups.get(key)
    if (!group) {
      const rank = missing ? 3 : home.kind === 'personal' ? 0 : home.kind === 'company' ? 1 : 2
      group = { key, title: homeTitle(home, at), missing, items: [], rank }
      groups.set(key, group)
    }
    group.items.push(a)
  }
  return [...groups.values()]
    .sort((x, y) => x.rank - y.rank || x.title.localeCompare(y.title, 'zh'))
    .map(({ rank: _rank, ...g }) => g)
}

/** The folder a home stands for now, when known. */
export function homePath(
  home: WorkspaceHome,
  spaces: FixedSpaces | null,
  at?: HomeLocation,
): string | undefined {
  if (home.kind === 'personal') return spaces?.personal?.workspacePath
  if (at) return at.status === 'missing' ? undefined : at.path
  if (home.kind === 'company')
    return spaces?.company?.projectId === home.projectId ? spaces.company.workspacePath : undefined
  return home.path
}

const within = (inner: string, outer: string) =>
  inner === outer || inner.startsWith(outer.replace(/[\\/]+$/, '') + '/')

/**
 * ADR 0042 §2.4: a home grants no access. When an affair belongs to a project but its agreement
 * reads no folder in or around that project, the user is told so. My Space is the fallback home,
 * so it is not flagged.
 */
export function homeNotRead(
  home: WorkspaceHome,
  path: string | undefined,
  agreedFolders: string[] | undefined,
  grants: Array<{ id: string; path: string }>,
): boolean {
  if (home.kind === 'personal' || !path || !agreedFolders) return false
  const agreed = new Set(agreedFolders.map((key) => key.toLowerCase()))
  return !grants.some(
    (g) =>
      agreed.has('folder:' + g.id.toLowerCase()) && (within(g.path, path) || within(path, g.path)),
  )
}
