import { isFixedSpacePath } from '@shared/fixed-spaces'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import { create } from 'zustand'
import { getWorkspaceStateOwnerKey, persistWorkspaceSection } from '../utils/workspace-state'
import type { LocalWorkspaceRef, RemoteWorkspaceRef } from '@shared/workspace-ref'
import { localWorkspaceRef, workspaceRefKey, sameWorkspaceIdentity } from '@shared/workspace-ref'

type OpenableWorkspaceRef = LocalWorkspaceRef | RemoteWorkspaceRef
const MAX_RECENT_WORKSPACES = 12

export interface ProjectStripSnapshot {
  version: 3
  openedAt?: Record<string, number>
  closedAt?: Record<string, number>
  pinnedWorkspaceKeys?: string[]
  /** Local display names keyed by remote workspace identity. Nothing is sent to the host. */
  remoteProjectNames?: Record<string, string>
  workspaceOrder?: string[]
  openProjectPaths: string[]
  openRemoteWorkspaceRefs?: RemoteWorkspaceRef[]
  recentWorkspaceRefs?: OpenableWorkspaceRef[]
  /** version 2 兼容读取，version 3 不再写入。 */
  recentRemoteWorkspaceRefs?: RemoteWorkspaceRef[]
}

type DropPlacement = 'before' | 'after'

interface OpenProjectsState {
  openedAt: Record<string, number>
  closedAt: Record<string, number>
  lastCreationParent: string
  replaceMovedWorkspace: (previous: string, current: string) => void
  pinnedWorkspaceKeys: string[]
  openWorkspaceRefs: OpenableWorkspaceRef[]
  toggleWorkspacePinned: (key: string) => void
  remoteProjectNames: Record<string, string>
  setRemoteProjectName: (key: string, name: string | null) => void
  /** Bumped after a local project's settings name changes, including a background project. */
  projectNamesRevision: number
  refreshProjectNames: () => void
  openProjectPaths: string[]
  openRemoteWorkspaceRefs: RemoteWorkspaceRef[]
  recentWorkspaceRefs: OpenableWorkspaceRef[]
  hydrated: boolean
  hydrate: (paths: string[]) => void
  addProject: (path: string) => void
  addRemoteProject: (ref: RemoteWorkspaceRef) => void
  replaceRemoteProject: (current: RemoteWorkspaceRef, confirmed: RemoteWorkspaceRef) => void
  removeRemoteProject: (ref: RemoteWorkspaceRef) => void
  removeProject: (path: string) => void
  forgetLocalProject: (path: string) => void
  reorderProject: (sourceKey: string, targetKey: string, placement: DropPlacement) => void
}

let openProjectsBootstrapPromise: Promise<void> | null = null

function normalizeProjectPath(path: unknown): string | null {
  if (typeof path !== 'string') return null
  const normalized = path.trim()
  return normalized.length > 0 ? normalized : null
}

export function normalizeOpenProjectPaths(paths: unknown): string[] {
  if (!Array.isArray(paths)) return []
  const result: string[] = []
  for (const value of paths) {
    const path = normalizeProjectPath(value)
    if (path && !result.includes(path)) result.push(path)
  }
  return result
}

export function reorderWorkspaceKeys(
  keys: string[],
  sourceKey: string,
  targetKey: string,
  placement: DropPlacement,
): string[] {
  if (sourceKey === targetKey) return keys
  const sourceIndex = keys.indexOf(sourceKey)
  const targetIndex = keys.indexOf(targetKey)
  if (sourceIndex < 0 || targetIndex < 0) return keys

  const next = keys.filter((key) => key !== sourceKey)
  const targetIndexAfterRemoval = next.indexOf(targetKey)
  const insertionIndex =
    placement === 'after' ? targetIndexAfterRemoval + 1 : targetIndexAfterRemoval
  next.splice(insertionIndex, 0, sourceKey)
  return next
}

// One ordered list for the strip and close navigation. The local and remote
// projections remain available to existing consumers and older snapshots.
function workspaceLists(paths: string[], remoteRefs: RemoteWorkspaceRef[], order: string[]) {
  const byKey = new Map<string, OpenableWorkspaceRef>()
  for (const path of paths) byKey.set(path, localWorkspaceRef(path))
  for (const ref of remoteRefs) byKey.set(workspaceRefKey(ref)!, ref)
  const openWorkspaceRefs: OpenableWorkspaceRef[] = []
  for (const key of order) {
    const ref = byKey.get(key)
    if (ref) {
      openWorkspaceRefs.push(ref)
      byKey.delete(key)
    }
  }
  // Missing keys are ignored. New entries and legacy snapshots use input order.
  openWorkspaceRefs.push(...byKey.values())
  const locals = openWorkspaceRefs.flatMap((ref) => (ref.kind === 'local' ? [ref.path] : []))

  return {
    openWorkspaceRefs,
    openProjectPaths: locals.every((path, i) => path === paths[i]) ? paths : locals,
    // Connection watchers subscribe to membership. A drag must not restart them.
    openRemoteWorkspaceRefs: remoteRefs,
  }
}

function workspaceKeys(refs: OpenableWorkspaceRef[]) {
  return refs.map((ref) => workspaceRefKey(ref)!)
}

function updateWorkspaceLists(
  state: OpenProjectsState,
  {
    openProjectPaths = state.openProjectPaths,
    openRemoteWorkspaceRefs = state.openRemoteWorkspaceRefs,
  }: Partial<Pick<OpenProjectsState, 'openProjectPaths' | 'openRemoteWorkspaceRefs'>>,
) {
  if (
    openProjectPaths === state.openProjectPaths &&
    openRemoteWorkspaceRefs === state.openRemoteWorkspaceRefs
  )
    return {}
  return workspaceLists(
    openProjectPaths,
    openRemoteWorkspaceRefs,
    workspaceKeys(state.openWorkspaceRefs),
  )
}

export function projectStripEntries(
  {
    openWorkspaceRefs,
    pinnedWorkspaceKeys,
  }: Pick<OpenProjectsState, 'openWorkspaceRefs' | 'pinnedWorkspaceKeys'>,
  spaces?: FixedSpaces | null,
) {
  const pinned = new Set(pinnedWorkspaceKeys)
  const group = (ref: OpenableWorkspaceRef) => Number(pinned.has(workspaceRefKey(ref)!))
  return openWorkspaceRefs
    .filter((ref) => ref.kind !== 'local' || !isFixedSpacePath(spaces, ref.path))
    .sort((a, b) => group(b) - group(a))
}

export function getProjectCloseSuccessor(paths: string[], closingPath: string): string | null {
  const index = paths.indexOf(closingPath)
  if (index < 0) return null
  return paths[index + 1] ?? paths[index - 1] ?? null
}

const CLOSED_WORKSPACE_WINDOW = 7 * 24 * 60 * 60 * 1000

// Local strip metadata only. Opening history is capped separately and cannot date a closure.
function recentClosures(times: unknown, openPaths: string[]) {
  const now = Date.now()
  const open = new Set(openPaths)
  const entries =
    times && typeof times === 'object' && !Array.isArray(times) ? Object.entries(times) : []
  return Object.fromEntries<number>(
    entries.filter(
      ([path, time]) =>
        path &&
        !open.has(path) &&
        Number.isSafeInteger(time) &&
        time > 0 &&
        time <= now &&
        now - time <= CLOSED_WORKSPACE_WINDOW,
    ),
  )
}

export function recentClosedWorkspaces() {
  const { closedAt, openProjectPaths } = useOpenProjectsStore.getState()
  const recent = recentClosures(closedAt, openProjectPaths)
  if (Object.keys(recent).length !== Object.keys(closedAt).length) {
    useOpenProjectsStore.setState({ closedAt: recent })
    persistOpenProjects()
  }
  return recent
}

function persistOpenProjects(): void {
  const {
    openWorkspaceRefs,
    openProjectPaths: paths,
    openRemoteWorkspaceRefs: remoteRefs,
    recentWorkspaceRefs: recentRefs,
    pinnedWorkspaceKeys,
    remoteProjectNames,
    openedAt,
    closedAt,
  } = useOpenProjectsStore.getState()
  const order = workspaceKeys(openWorkspaceRefs)
  const defaultOrder = [...paths, ...workspaceKeys(remoteRefs)]
  const mixed = order.some((key, index) => key !== defaultOrder[index])
  const closures = recentClosures(closedAt, paths)
  const recentTimes = recentTimestamps(recentRefs, openedAt)
  const snapshot: ProjectStripSnapshot = {
    ...(Object.keys(closures).length ? { closedAt: closures } : {}),
    ...(Object.keys(recentTimes).length ? { openedAt: recentTimes } : {}),
    ...(pinnedWorkspaceKeys.length ? { pinnedWorkspaceKeys } : {}),
    ...(Object.keys(remoteProjectNames).length ? { remoteProjectNames } : {}),
    version: 3,
    openProjectPaths: paths,
    ...(mixed ? { workspaceOrder: order } : {}),
    ...(remoteRefs.length > 0 ? { openRemoteWorkspaceRefs: remoteRefs } : {}),
    ...(recentRefs.length > 0 ? { recentWorkspaceRefs: recentRefs } : {}),
  }
  persistWorkspaceSection('projectStrip', snapshot, null, null)
}

function readProjectStripSnapshot(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  const snapshot = value as Partial<ProjectStripSnapshot>
  return normalizeOpenProjectPaths(snapshot.openProjectPaths)
}

function readRemoteProjectNames(value: unknown): Record<string, string> {
  const names = (value as Partial<ProjectStripSnapshot> | undefined)?.remoteProjectNames
  if (!names || typeof names !== 'object' || Array.isArray(names)) return {}
  return Object.fromEntries(
    Object.entries(names).filter(
      ([key, name]) => key && typeof name === 'string' && name.trim() && name.length <= 80,
    ),
  )
}

function normalizeRemoteWorkspaceRefs(refs: unknown): RemoteWorkspaceRef[] {
  if (!Array.isArray(refs)) return []
  const seen = new Set<string>()
  return refs.filter((ref): ref is RemoteWorkspaceRef => {
    if (!ref || ref.kind !== 'remote') return false
    if (ref.transport !== 'cclink' && ref.transport !== 'codexhost') return false
    if (
      ![ref.endpointId, ref.workspaceId, ref.path].every(
        (item) => typeof item === 'string' && item.length > 0 && item.length <= 4096,
      )
    )
      return false
    const key = workspaceRefKey(ref)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function normalizeRecentWorkspaceRefs(refs: unknown): OpenableWorkspaceRef[] {
  if (!Array.isArray(refs)) return []
  const result: OpenableWorkspaceRef[] = []
  const seen = new Set<string>()
  for (const value of refs) {
    let ref: OpenableWorkspaceRef | null = null
    if (value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'local') {
      const path = normalizeProjectPath((value as { path?: unknown }).path)
      if (path) ref = localWorkspaceRef(path)
    } else {
      ref = normalizeRemoteWorkspaceRefs([value])[0] ?? null
    }
    if (!ref) continue
    const key = workspaceRefKey(ref)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(ref)
    if (result.length >= MAX_RECENT_WORKSPACES) break
  }
  return result
}

function promoteRecentWorkspace(
  recentRefs: OpenableWorkspaceRef[],
  ref: OpenableWorkspaceRef,
): OpenableWorkspaceRef[] {
  const key = workspaceRefKey(ref)
  return [ref, ...recentRefs.filter((item) => workspaceRefKey(item) !== key)].slice(
    0,
    MAX_RECENT_WORKSPACES,
  )
}

function readRemoteProjectStripSnapshot(value: unknown): RemoteWorkspaceRef[] {
  if (!value || typeof value !== 'object') return []
  return normalizeRemoteWorkspaceRefs(
    (value as Partial<ProjectStripSnapshot>).openRemoteWorkspaceRefs,
  )
}

function readRecentRemoteProjectStripSnapshot(value: unknown): RemoteWorkspaceRef[] {
  if (!value || typeof value !== 'object') return []
  return normalizeRemoteWorkspaceRefs(
    (value as Partial<ProjectStripSnapshot>).recentRemoteWorkspaceRefs,
  )
}

function readRecentProjectStripSnapshot(value: unknown): OpenableWorkspaceRef[] {
  if (!value || typeof value !== 'object') return []
  return normalizeRecentWorkspaceRefs((value as Partial<ProjectStripSnapshot>).recentWorkspaceRefs)
}

function recentTimestamps(
  refs: OpenableWorkspaceRef[],
  times?: Record<string, number>,
  opened?: string,
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const ref of refs) {
    const key = workspaceRefKey(ref)!
    const time = key === opened ? Date.now() : times?.[key]
    if (time && Number.isSafeInteger(time) && time > 0 && time <= Date.now()) result[key] = time
  }
  return result
}

export const useOpenProjectsStore = create<OpenProjectsState>((set, get) => ({
  openedAt: {},
  closedAt: {},
  lastCreationParent: '',
  replaceMovedWorkspace: (previous, current) => {
    const state = get()
    if (previous === current || !state.openProjectPaths.includes(current)) return
    const replace = (paths: string[]) => [
      ...new Set(paths.map((p) => (p === previous ? current : p))),
    ]
    const openProjectPaths = replace(state.openProjectPaths)
    const recentWorkspaceRefs = state.recentWorkspaceRefs.filter(
      (ref) => ref.kind !== 'local' || ref.path !== previous,
    )
    set({
      ...workspaceLists(
        openProjectPaths,
        state.openRemoteWorkspaceRefs,
        replace(workspaceKeys(state.openWorkspaceRefs)),
      ),
      recentWorkspaceRefs,
      pinnedWorkspaceKeys: replace(state.pinnedWorkspaceKeys),
      closedAt: recentClosures(state.closedAt, [...openProjectPaths, previous]),
      openedAt: recentTimestamps(recentWorkspaceRefs, state.openedAt),
    })
    persistOpenProjects()
  },
  pinnedWorkspaceKeys: [],
  toggleWorkspacePinned: (key) => {
    const { openProjectPaths, openRemoteWorkspaceRefs, pinnedWorkspaceKeys } = get()
    if (
      !openProjectPaths.includes(key) &&
      !openRemoteWorkspaceRefs.some((ref) => workspaceRefKey(ref) === key)
    )
      return
    set({
      pinnedWorkspaceKeys: pinnedWorkspaceKeys.includes(key)
        ? pinnedWorkspaceKeys.filter((item) => item !== key)
        : [...pinnedWorkspaceKeys, key],
    })
    persistOpenProjects()
  },
  remoteProjectNames: {},
  setRemoteProjectName: (key, name) => {
    const { [key]: previous, ...rest } = get().remoteProjectNames
    if ((previous ?? null) === name) return
    set({ remoteProjectNames: name === null ? rest : { ...rest, [key]: name } })
    persistOpenProjects()
  },
  projectNamesRevision: 0,
  refreshProjectNames: () => set({ projectNamesRevision: get().projectNamesRevision + 1 }),
  openWorkspaceRefs: [],
  openProjectPaths: [],
  openRemoteWorkspaceRefs: [],
  recentWorkspaceRefs: [],
  hydrated: false,

  hydrate: (paths) => {
    const openProjectPaths = normalizeOpenProjectPaths(paths)
    set({
      ...workspaceLists(openProjectPaths, get().openRemoteWorkspaceRefs, []),
      closedAt: recentClosures(get().closedAt, openProjectPaths),
      hydrated: true,
    })
  },

  addProject: (path) => {
    const normalized = normalizeProjectPath(path)
    if (!normalized) return
    const openProjectPaths = get().openProjectPaths.includes(normalized)
      ? get().openProjectPaths
      : [...get().openProjectPaths, normalized]
    const recentWorkspaceRefs = promoteRecentWorkspace(
      get().recentWorkspaceRefs,
      localWorkspaceRef(normalized),
    )
    set({
      ...updateWorkspaceLists(get(), { openProjectPaths }),
      recentWorkspaceRefs,
      closedAt: recentClosures(get().closedAt, openProjectPaths),
      openedAt: recentTimestamps(
        recentWorkspaceRefs,
        get().openedAt,
        workspaceRefKey(localWorkspaceRef(normalized))!,
      ),
    })
    persistOpenProjects()
  },

  addRemoteProject: (ref) => {
    const key = workspaceRefKey(ref)
    const openRemoteWorkspaceRefs = get().openRemoteWorkspaceRefs.some(
      (item) => workspaceRefKey(item) === key,
    )
      ? get().openRemoteWorkspaceRefs
      : [...get().openRemoteWorkspaceRefs, ref]
    const recentWorkspaceRefs = promoteRecentWorkspace(get().recentWorkspaceRefs, ref)
    set({
      ...updateWorkspaceLists(get(), { openRemoteWorkspaceRefs }),
      recentWorkspaceRefs,
      openedAt: recentTimestamps(recentWorkspaceRefs, get().openedAt, key!),
    })
    persistOpenProjects()
  },

  replaceRemoteProject: (current, confirmed) => {
    const currentKey = workspaceRefKey(current)
    if (!get().openRemoteWorkspaceRefs.some((item) => workspaceRefKey(item) === currentKey)) return
    const seen = new Set<string>()
    const openRemoteWorkspaceRefs = get().openRemoteWorkspaceRefs.flatMap((item) => {
      const candidate = workspaceRefKey(item) === currentKey ? confirmed : item
      const key = workspaceRefKey(candidate)
      if (!key || seen.has(key)) return []
      seen.add(key)
      return [candidate]
    })
    const confirmedKey = workspaceRefKey(confirmed)
    const recentWorkspaceRefs = [
      confirmed,
      ...get().recentWorkspaceRefs.filter((item) => {
        const key = workspaceRefKey(item)
        return key !== currentKey && key !== confirmedKey
      }),
    ].slice(0, MAX_RECENT_WORKSPACES)
    const pinnedWorkspaceKeys = [
      ...new Set(
        get().pinnedWorkspaceKeys.map((key) => (key === currentKey ? confirmedKey! : key)),
      ),
    ]
    const order = workspaceKeys(get().openWorkspaceRefs).map((key) =>
      key === currentKey ? confirmedKey! : key,
    )
    // The host may confirm a canonical id for the same project. Its chosen name follows it.
    const { [currentKey!]: name, ...otherNames } = get().remoteProjectNames
    set({
      ...workspaceLists(get().openProjectPaths, openRemoteWorkspaceRefs, order),
      recentWorkspaceRefs,
      pinnedWorkspaceKeys,
      ...(name && currentKey !== confirmedKey
        ? { remoteProjectNames: { [confirmedKey!]: name, ...otherNames } }
        : {}),
    })
    persistOpenProjects()
  },

  removeRemoteProject: (ref) => {
    const key = workspaceRefKey(ref)
    const openRemoteWorkspaceRefs = get().openRemoteWorkspaceRefs.filter(
      (item) => workspaceRefKey(item) !== key,
    )
    if (openRemoteWorkspaceRefs.length === get().openRemoteWorkspaceRefs.length) return
    set({
      ...updateWorkspaceLists(get(), { openRemoteWorkspaceRefs }),
      pinnedWorkspaceKeys: get().pinnedWorkspaceKeys.filter((item) => item !== key),
    })
    persistOpenProjects()
  },

  removeProject: (path) => {
    const openProjectPaths = get().openProjectPaths.filter((item) => item !== path)
    if (openProjectPaths.length === get().openProjectPaths.length) return
    set({
      ...updateWorkspaceLists(get(), { openProjectPaths }),
      closedAt: { ...recentClosures(get().closedAt, openProjectPaths), [path]: Date.now() },
      pinnedWorkspaceKeys: get().pinnedWorkspaceKeys.filter((item) => item !== path),
    })
    persistOpenProjects()
  },

  forgetLocalProject: (path) => {
    const normalized = normalizeProjectPath(path)
    if (!normalized) return
    const openProjectPaths = get().openProjectPaths.filter((item) => item !== normalized)
    const recentWorkspaceRefs = get().recentWorkspaceRefs.filter(
      (item) => item.kind !== 'local' || item.path !== normalized,
    )
    if (
      openProjectPaths.length === get().openProjectPaths.length &&
      !Object.hasOwn(get().closedAt, normalized) &&
      recentWorkspaceRefs.length === get().recentWorkspaceRefs.length
    )
      return
    set({
      ...updateWorkspaceLists(get(), { openProjectPaths }),
      recentWorkspaceRefs,
      closedAt: recentClosures(get().closedAt, [...openProjectPaths, normalized]),
      pinnedWorkspaceKeys: get().pinnedWorkspaceKeys.filter((item) => item !== normalized),
    })
    persistOpenProjects()
  },

  reorderProject: (sourceKey, targetKey, placement) => {
    const { pinnedWorkspaceKeys, openWorkspaceRefs, openProjectPaths, openRemoteWorkspaceRefs } =
      get()
    if (pinnedWorkspaceKeys.includes(sourceKey) !== pinnedWorkspaceKeys.includes(targetKey)) return
    const current = workspaceKeys(openWorkspaceRefs)
    const next = reorderWorkspaceKeys(current, sourceKey, targetKey, placement)
    if (next.every((key, i) => key === current[i])) return
    set(workspaceLists(openProjectPaths, openRemoteWorkspaceRefs, next))
    persistOpenProjects()
  },
}))

async function resolveExistingProjectPaths(paths: string[]): Promise<string[]> {
  const resolved = await Promise.all(
    paths.map(async (path) => {
      const result = await window.cclinkStudio.workspaceState
        .resolveLocalWorkspace(path)
        .catch(() => ({ valid: false, workspacePath: null }))
      return result.valid ? result.workspacePath : null
    }),
  )
  return normalizeOpenProjectPaths(resolved)
}

async function resolveRecentWorkspaceRefs(
  refs: OpenableWorkspaceRef[],
): Promise<OpenableWorkspaceRef[]> {
  const resolved = await Promise.all(
    refs.map(async (ref) => {
      if (ref.kind === 'remote') return ref
      const result = await window.cclinkStudio.workspaceState
        .resolveLocalWorkspace(ref.path)
        .catch(() => ({ valid: false, workspacePath: null }))
      // A moved folder stays recoverable in history, but is never restored as an active tab.
      if (
        'error' in result &&
        /ENOENT|ENOTDIR|no such file|not a directory/i.test(String(result.error))
      )
        return ref
      return result.valid && result.workspacePath ? localWorkspaceRef(result.workspacePath) : null
    }),
  )
  return normalizeRecentWorkspaceRefs(resolved)
}

export async function restoreOpenProjects(
  currentWorkspacePath: string | null,
  recentLocalPaths: string[] = [],
): Promise<void> {
  const snapshot = await window.cclinkStudio.workspaceState.get(null, null).catch(() => null)
  let strip = snapshot?.sections.projectStrip
  let persistedPaths = readProjectStripSnapshot(strip)
  let persistedRemoteRefs = readRemoteProjectStripSnapshot(strip)
  let persistedRecentRefs = readRecentProjectStripSnapshot(strip)
  let persistedRecentRemoteRefs = readRecentRemoteProjectStripSnapshot(strip)
  let snapshotVersion = (snapshot?.sections.projectStrip as { version?: unknown } | undefined)
    ?.version
  let migratedLegacySnapshot = false

  // 迁移旧版按本地身份保存的项目列表；迁移后只维护应用级全局副本。
  if (
    persistedPaths.length === 0 &&
    !(strip as Partial<ProjectStripSnapshot> | undefined)?.closedAt &&
    persistedRemoteRefs.length === 0 &&
    persistedRecentRefs.length === 0 &&
    persistedRecentRemoteRefs.length === 0
  ) {
    const legacySnapshot = await window.cclinkStudio.workspaceState
      .get(null, getWorkspaceStateOwnerKey())
      .catch(() => null)
    strip = legacySnapshot?.sections.projectStrip
    persistedPaths = readProjectStripSnapshot(strip)
    persistedRemoteRefs = readRemoteProjectStripSnapshot(strip)
    persistedRecentRefs = readRecentProjectStripSnapshot(strip)
    persistedRecentRemoteRefs = readRecentRemoteProjectStripSnapshot(strip)
    snapshotVersion = (legacySnapshot?.sections.projectStrip as { version?: unknown } | undefined)
      ?.version
    migratedLegacySnapshot =
      persistedPaths.length > 0 ||
      persistedRemoteRefs.length > 0 ||
      persistedRecentRefs.length > 0 ||
      persistedRecentRemoteRefs.length > 0
  }
  const candidatePaths =
    persistedPaths.length > 0 ? persistedPaths : currentWorkspacePath ? [currentWorkspacePath] : []
  const openProjectPaths = await resolveExistingProjectPaths(candidatePaths)

  if (currentWorkspacePath && !openProjectPaths.includes(currentWorkspacePath)) {
    const resolvedCurrent = await resolveExistingProjectPaths([currentWorkspacePath])
    if (resolvedCurrent[0] && !openProjectPaths.includes(resolvedCurrent[0])) {
      openProjectPaths.push(resolvedCurrent[0])
    }
  }

  const migrationRecentRefs = normalizeRecentWorkspaceRefs([
    ...normalizeOpenProjectPaths(
      recentLocalPaths.length > 0 ? recentLocalPaths : persistedPaths,
    ).map(localWorkspaceRef),
    ...(persistedRecentRemoteRefs.length > 0 ? persistedRecentRemoteRefs : persistedRemoteRefs),
  ])
  // New snapshots record actual opening times, preserving remote/local ordering.
  // The local settings list remains the compatibility/recovery source for
  // installations that predate the unified v3 project-strip snapshot. Merge it
  // before validating paths: a v3 snapshot can contain only stale temporary or
  // deleted paths, and choosing it solely because it is non-empty would hide a
  // still-valid local project from History.
  let recentWorkspaceRefs = await resolveRecentWorkspaceRefs(
    normalizeRecentWorkspaceRefs(
      (strip as Partial<ProjectStripSnapshot> | undefined)?.openedAt
        ? [...persistedRecentRefs, ...migrationRecentRefs]
        : [...migrationRecentRefs, ...persistedRecentRefs],
    ),
  )
  if (currentWorkspacePath && openProjectPaths.includes(currentWorkspacePath)) {
    recentWorkspaceRefs = promoteRecentWorkspace(
      recentWorkspaceRefs,
      localWorkspaceRef(currentWorkspacePath),
    )
  }

  const openKeys = new Set([...openProjectPaths, ...persistedRemoteRefs.map(workspaceRefKey)])
  const pinnedWorkspaceKeys = normalizeOpenProjectPaths(
    (strip as Partial<ProjectStripSnapshot> | undefined)?.pinnedWorkspaceKeys,
  ).filter((key) => openKeys.has(key))
  const persistedClosures = (strip as Partial<ProjectStripSnapshot> | undefined)?.closedAt
  const closedAt = recentClosures(persistedClosures, openProjectPaths)
  const pruned =
    persistedClosures && Object.keys(closedAt).length !== Object.keys(persistedClosures).length
  useOpenProjectsStore.setState({
    hydrated: true,
    closedAt,
    openedAt: recentTimestamps(
      recentWorkspaceRefs,
      (strip as Partial<ProjectStripSnapshot> | undefined)?.openedAt,
    ),
    ...workspaceLists(
      openProjectPaths,
      persistedRemoteRefs,
      normalizeOpenProjectPaths(
        (strip as Partial<ProjectStripSnapshot> | undefined)?.workspaceOrder,
      ),
    ),
    pinnedWorkspaceKeys,
    remoteProjectNames: readRemoteProjectNames(strip),
    recentWorkspaceRefs,
  })

  if (
    pruned ||
    ((migratedLegacySnapshot ||
      snapshotVersion !== 3 ||
      JSON.stringify(openProjectPaths) !== JSON.stringify(persistedPaths) ||
      JSON.stringify(recentWorkspaceRefs) !== JSON.stringify(persistedRecentRefs)) &&
      (persistedPaths.length > 0 ||
        openProjectPaths.length > 0 ||
        persistedRemoteRefs.length > 0 ||
        recentWorkspaceRefs.length > 0))
  ) {
    persistOpenProjects()
  }
}

export function runOpenProjectsBootstrapOnce(
  currentWorkspacePath: string | null,
  recentLocalPaths: string[] = [],
): Promise<void> {
  if (!openProjectsBootstrapPromise) {
    openProjectsBootstrapPromise = restoreOpenProjects(
      currentWorkspacePath,
      recentLocalPaths,
    ).catch((error) => {
      openProjectsBootstrapPromise = null
      throw error
    })
  }
  return openProjectsBootstrapPromise
}

export function resetOpenProjectsBootstrapForTests(): void {
  openProjectsBootstrapPromise = null
}

/** A pending close or a delayed window event belongs to the specific opening
 * it observed, even if the same project is closed and opened again. */
export function captureProjectOpening(key: string, expected: 'open' | 'closed' = 'open') {
  const initial = useOpenProjectsStore.getState()
  const remote = initial.openRemoteWorkspaceRefs.find((ref) => workspaceRefKey(ref) === key)
  return () => {
    const state = useOpenProjectsStore.getState()
    if (
      state.openedAt[key] !== initial.openedAt[key] ||
      state.closedAt[key] !== initial.closedAt[key]
    )
      return false
    const live = state.openRemoteWorkspaceRefs.find((ref) => workspaceRefKey(ref) === key)
    if (expected === 'closed') return !live && !state.openProjectPaths.includes(key)
    if (Object.hasOwn(state.closedAt, key)) return false
    return remote
      ? !!live && sameWorkspaceIdentity(remote, live)
      : state.openProjectPaths.includes(key)
  }
}

// Undo restores only the affected tabs. Keep unrelated opens, closes and pin changes.
export function captureCompanyTabs(paths: string[]) {
  const before = useOpenProjectsStore.getState()
  const order = workspaceKeys(before.openWorkspaceRefs)
  return () => {
    const state = useOpenProjectsStore.getState()
    const local = [
      ...new Set([
        ...state.openProjectPaths,
        ...paths.filter((p) => before.openProjectPaths.includes(p)),
      ]),
    ]
    const keys = workspaceKeys(state.openWorkspaceRefs).filter((k) => !paths.includes(k))
    for (const key of order.filter((k) => paths.includes(k))) {
      const successor = order.slice(order.indexOf(key) + 1).find((k) => keys.includes(k))
      keys.splice(successor ? keys.indexOf(successor) : keys.length, 0, key)
    }
    useOpenProjectsStore.setState({
      ...workspaceLists(local, state.openRemoteWorkspaceRefs, keys),
      pinnedWorkspaceKeys: [
        ...state.pinnedWorkspaceKeys.filter((k) => !paths.includes(k)),
        ...before.pinnedWorkspaceKeys.filter((k) => paths.includes(k)),
      ],
      closedAt: recentClosures(state.closedAt, local),
    })
    persistOpenProjects()
  }
}
