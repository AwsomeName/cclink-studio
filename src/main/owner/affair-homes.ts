import { basename } from 'node:path'
import type { FixedSpaces } from '../../shared/ipc/workspace-state'
import type { HomeLocation, WorkspaceHome } from '../../shared/owner/affair'

/**
 * Where affairs show up (ADR 0042 §2). The main process owns both questions the renderer must not
 * answer by itself: what a chosen home really is (real path, project id, My Space or the company),
 * and whether a stored home can still be found.
 */
export interface AffairHomes {
  /** The home as stored: a real path with its project id. Throws when it cannot be a home. */
  normalize(home: WorkspaceHome): Promise<WorkspaceHome>
  /** Where the home is now. My Space is always here, and so is a company bound before. */
  locate(home: WorkspaceHome): Promise<HomeLocation>
}

export interface AffairHomeHost {
  spaces: () => FixedSpaces
  /** A local project folder's real path; throws when it is not a usable project folder. */
  resolve: (path: string) => Promise<string>
  /** The project's stable id, created on first use like opening the project does. */
  projectId: (path: string) => Promise<string | null>
  /** Finds a project by its stored path, or by its id when it moved. */
  find: (path: string | null, projectId: string | null) => Promise<HomeLocation>
}

export function affairHomes(host: AffairHomeHost): AffairHomes {
  return {
    async normalize(home) {
      if (home.kind === 'remote') throw Error('远程项目暂不支持运行本地 Bot')
      const spaces = host.spaces()
      if (home.kind === 'personal') return { kind: 'personal' }
      if (home.kind === 'company') {
        const company = spaces.company
        if (!company || company.projectId !== home.projectId)
          throw Error('只能归到当前绑定的“我的公司”')
        return {
          kind: 'company',
          projectId: company.projectId,
          label: basename(company.workspacePath),
        }
      }
      const path = await host.resolve(home.path)
      if (spaces.personal && path === spaces.personal.workspacePath) return { kind: 'personal' }
      if (spaces.company && path === spaces.company.workspacePath)
        return {
          kind: 'company',
          projectId: spaces.company.projectId,
          label: basename(path),
        }
      const projectId = await host.projectId(path).catch(() => null)
      return { kind: 'local', path, projectId, label: basename(path) }
    },
    async locate(home) {
      if (home.kind === 'remote') return { status: 'remote_unsupported' }
      const spaces = host.spaces()
      if (home.kind === 'personal') return { status: 'here', path: spaces.personal?.workspacePath }
      if (home.kind === 'company') {
        if (spaces.company?.projectId === home.projectId)
          return { status: 'here', path: spaces.company.workspacePath }
        // Rebound to another company: the old one keeps its affairs under its own name (ADR 0042
        // §2). It was replaced, not lost, so it is never 「原项目找不到了」; when its folder is still
        // known by id, that is where it is.
        const found = await host.find(null, home.projectId)
        return found.status === 'missing' ? { status: 'here' } : found
      }
      return host.find(home.path, home.projectId ?? null)
    },
  }
}
