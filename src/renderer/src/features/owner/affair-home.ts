import type { FixedSpaces } from '@shared/ipc/workspace-state'
import type { WorkspaceHome } from '@shared/owner/affair'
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

/** Whether the affair belongs to the workspace open in the top bar. */
export function homeMatches(
  home: WorkspaceHome,
  active: WorkspaceRef,
  spaces: FixedSpaces | null,
): boolean {
  if (active.kind !== 'local') return false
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
 * What the home picker offers: My Space, the bound company, then the local projects open in the
 * top bar. Remote projects are not offered: Bot cannot read remote files yet.
 */
export function homeOptions(
  spaces: FixedSpaces | null,
  openProjectPaths: string[],
  current: WorkspaceHome,
): WorkspaceHome[] {
  const options: WorkspaceHome[] = [PERSONAL_HOME]
  if (spaces?.company) options.push(homeForPath(spaces.company.workspacePath, spaces))
  for (const path of openProjectPaths) {
    const home = homeForPath(path, spaces)
    if (home.kind === 'local') options.push(home)
  }
  if (!options.some((o) => homeKey(o) === homeKey(current))) options.push(current)
  return options
}
