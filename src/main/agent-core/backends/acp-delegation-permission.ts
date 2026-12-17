import { realpath as fsRealpath } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'

export interface AcpPermissionDecision {
  kind: string | null
  allowed: boolean
  reason:
    | 'in-project'
    | 'outside-project'
    | 'no-location'
    | 'review-mode'
    | 'execute-allowed'
    | 'kind-denied'
    | 'full-access'
  paths: string[]
}

/**
 * Decides an ACP `session/request_permission` request for project-scoped agy delegation (ADR 0047).
 */
export async function decideAcpDelegationPermission(input: {
  kind: string | null | undefined
  locations: ReadonlyArray<{ path: string }> | null | undefined
  mode: 'review' | 'edit'
  fullAccess?: boolean
  projectRoot: string
  realpath?: (p: string) => Promise<string>
}): Promise<AcpPermissionDecision> {
  const kind = input.kind ?? null
  const realpathFn = input.realpath ?? fsRealpath
  const canonicalRoot = await resolveWithExistingAncestor(resolve(input.projectRoot), realpathFn)

  const rawPaths = (input.locations ?? [])
    .map((location) => location.path)
    .filter((candidate) => typeof candidate === 'string' && candidate.trim().length > 0)

  const paths = await Promise.all(
    rawPaths.map((rawPath) =>
      resolveWithExistingAncestor(resolve(canonicalRoot, rawPath), realpathFn),
    ),
  )

  if (
    input.fullAccess &&
    (input.mode === 'edit' || ['read', 'search', 'fetch', 'think'].includes(kind ?? ''))
  )
    return { kind, allowed: true, reason: 'full-access', paths }

  const allInProject =
    paths.length > 0 && paths.every((candidate) => isWithinProject(canonicalRoot, candidate))

  if (kind === 'read' || kind === 'search') {
    if (paths.length === 0) {
      return { kind, allowed: true, reason: 'no-location', paths }
    }
    return {
      kind,
      allowed: allInProject,
      reason: allInProject ? 'in-project' : 'outside-project',
      paths,
    }
  }

  if (kind === 'edit' || kind === 'delete' || kind === 'move') {
    if (input.mode === 'review') {
      return { kind, allowed: false, reason: 'review-mode', paths }
    }
    if (paths.length === 0) {
      return { kind, allowed: false, reason: 'no-location', paths }
    }
    return {
      kind,
      allowed: allInProject,
      reason: allInProject ? 'in-project' : 'outside-project',
      paths,
    }
  }

  if (kind === 'execute') {
    if (input.mode === 'review') {
      return { kind, allowed: false, reason: 'review-mode', paths }
    }
    return { kind, allowed: true, reason: 'execute-allowed', paths }
  }

  if (kind === 'fetch' || kind === 'think') {
    if (paths.length === 0) {
      return { kind, allowed: true, reason: 'no-location', paths }
    }
    return {
      kind,
      allowed: allInProject,
      reason: allInProject ? 'in-project' : 'outside-project',
      paths,
    }
  }

  return { kind, allowed: false, reason: 'kind-denied', paths }
}

function isWithinProject(projectRoot: string, candidatePath: string): boolean {
  if (candidatePath === projectRoot) return true
  const prefix = projectRoot.endsWith(sep) ? projectRoot : projectRoot + sep
  return candidatePath.startsWith(prefix)
}

async function resolveWithExistingAncestor(
  targetPath: string,
  realpathFn: (p: string) => Promise<string>,
): Promise<string> {
  let current = resolve(targetPath)
  const missingSegments: string[] = []
  while (true) {
    try {
      const resolvedAncestor = resolve(await realpathFn(current))
      return missingSegments.length > 0
        ? resolve(join(resolvedAncestor, ...missingSegments.reverse()))
        : resolvedAncestor
    } catch {
      const parent = dirname(current)
      if (parent === current) {
        return missingSegments.length > 0
          ? resolve(join(current, ...missingSegments.reverse()))
          : current
      }
      missingSegments.push(basename(current))
      current = parent
    }
  }
}
