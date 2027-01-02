import { useCclinkStore } from '../../stores/cclink-store'
import {
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { useRemoteRecovery } from '../cclink-remote/remote-recovery'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import { useToastStore } from '../../components/common/Toast'
import type { CapabilityDetailDto } from '@shared/ipc/custom-capability'
import type { CapabilityAction } from '@shared/ipc/custom-capability-contract'
import {
  sameWorkspaceIdentity,
  type ProjectRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useEffect } from 'react'
import type {
  CapabilitySummaryDto,
  CapabilityMode,
  CapabilityViewDto,
  AgentRequestStatus,
} from '@shared/ipc/custom-capability'
import type { Tab } from '../../types'
import { isStandardProject } from '../../stores/workspace-store'
import { useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { runChange } from '../remote-session/project-change'

import {
  ProjectSessionPort,
  projectCurrent,
  type Intent,
} from '../remote-session/project-session-port'
import { useCapabilities, type Page, type DialogAction } from './capability-projection'
export { useCapabilities, type DialogAction }
const { getState: get, setState: set } = useCapabilities
const api = () => window.cclinkStudio.customCapability
const message = (error: unknown) => (error instanceof Error ? error.message : '操作失败，请重试')
function page(id: string) {
  const current = get().pages[id]
  if (Object.hasOwn(get().pages, id)) return current
  const value: Page = { id, instance: crypto.randomUUID(), mode: 'work', files: [] }
  set({ pages: { ...get().pages, [id]: value } })
  return value
}
function patch(p: Page, update: Partial<Page>) {
  const { pages } = get()
  if (pages[p.id]?.instance === p.instance)
    set({ pages: { ...pages, [p.id]: { ...pages[p.id], ...update } } })
}
function target(p: Page) {
  return { workspaceRef: get().root!, id: p.id, instance: p.instance }
}
export function useHomeSupported() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const standard = useWorkspaceStore(isStandardProject)
  const fixed = useFixedSpacesStore(
    (s) => ref.kind === 'local' && isFixedSpacePath(s.spaces, ref.path),
  )
  return ref.kind === 'remote' || (standard && !fixed)
}

export function useCanCreateCapability() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const agent = useCapabilities((s) => s.canUseAgent)
  const closed = useCodexHostSessionStore((s) =>
    ref.kind === 'remote' && ref.transport === 'codexhost'
      ? codexHostWorkspaceEntry(s, ref)?.data?.chatEnabled === false
      : false,
  )
  return ref.kind !== 'remote' || (!!agent && !closed)
}

let homeRevision = 0
async function readHome(root: ProjectRef) {
  const current = projectCurrent(root)
  const revision = ++homeRevision
  try {
    const homeId = await api().home({ workspaceRef: root })
    if (current() && revision === homeRevision) set({ homeId, homeError: undefined })
  } catch (e) {
    if (current() && revision === homeRevision) set({ homeId: null, homeError: message(e) })
  }
}
export function homeNavigation(settings = false) {
  const ref = get().root
  if (!ref || !projectCurrent(ref)()) return
  if (settings) set({ focusHome: true })
  showWorkspaceHome(ref, 'user', settings ? 'workspace' : undefined)
}
export async function chooseHome(id: string | null, stay = false, confirm?: CapabilityDetailDto) {
  const { root, savingHome, homeId } = get()
  if (!root || savingHome || homeId === undefined) return
  const active = projectCurrent(root)
  const current = () => active() && root === get().root
  set({ savingHome: true })
  try {
    let detail = confirm
    if (id) {
      if (confirm)
        detail = await api().trust({ workspaceRef: root, id, expectedHash: confirm.hash })
      else detail = await api().open({ workspaceRef: root, id })
      if (!current()) return
      if (detail.status === 'untrusted' || detail.status === 'changed') {
        set({ choosing: { detail, stay } })
        return
      }
      if (detail.status !== 'ready') throw Error(detail.reason || '能力不可用')
    }
    const saved = await api().home({
      workspaceRef: root,
      selection: detail ? { id: detail.id, expectedHash: detail.hash } : null,
    })
    if (!current()) return
    homeRevision++
    set({ homeId: saved, temporaryDefault: false, choosing: undefined, homeError: undefined })
    if (!stay) homeNavigation()
    useToastStore.getState().show(
      detail ? '已将「' + detail.name + '」设为项目首页' : '已恢复默认首页',
      'success',
      stay
        ? {
            action: {
              label: '查看首页',
              run: () => {
                if (current()) homeNavigation()
              },
            },
            durationMs: 6000,
          }
        : undefined,
    )
  } catch (e) {
    if (current()) useToastStore.getState().show('首页未保存：' + message(e), 'error')
  } finally {
    if (current()) set({ savingHome: false })
  }
}

let listing = 0
export function refreshCapabilityList() {
  const { root, canUseAgent } = get()
  const pending = readCapabilityList()
  if (root?.kind === 'remote' && canUseAgent === undefined) {
    set({ sessionRead: pending })
    void pending.then(() => {
      if (get().sessionRead === pending) set({ sessionRead: undefined })
    })
  }
  return pending
}
async function readCapabilityList() {
  const workspaceRef = get().root
  if (!workspaceRef) return
  const active = projectCurrent(workspaceRef)
  const sequence = ++listing
  try {
    const { items, truncated, canUseAgent } = await api().list({ workspaceRef })
    if (!active() || listing !== sequence || get().root !== workspaceRef) return
    // Rehydrate the persisted bindings even when no capability page has been opened.
    const sessions: ReturnType<typeof get>['sessions'] = {}
    if (workspaceRef.kind === 'remote') {
      await Promise.all(
        items.map(async ({ id }) => {
          for (const mode of ['design', 'work'] as const) {
            const { conversationId } = await ProjectSessionPort.lookup(workspaceRef, id, mode)
            if (!active() || sequence !== listing) return
            if (conversationId) sessions[id] = { ...sessions[id], [mode]: conversationId }
          }
        }),
      )
    }
    if (active() && listing === sequence && get().root === workspaceRef)
      set({
        items,
        offline: false,
        canUseAgent,
        ...(workspaceRef.kind === 'remote' && { sessions: { ...sessions, ...get().sessions } }),
        warning: truncated ? '能力数量超过上限，已截断' : undefined,
      })
  } catch (e) {
    if (active() && listing === sequence) set({ warning: message(e), canUseAgent: false })
  }
}
function viewChanged(p: Page, view: CapabilityViewDto) {
  const old = get().pages[p.id]?.view
  if (
    !old ||
    view.generation > old.generation ||
    (view.generation === old.generation && view.revision >= old.revision)
  )
    patch(p, { view })
}
const reads = new Map<string, number>()
async function dataFiles(p: Page) {
  const i = { workspaceRef: get().root!, id: p.id }
  const detail = get().pages[p.id]?.detail
  if (detail?.status !== 'ready') return
  try {
    const files = await api().dataFiles(i)
    if (get().pages[p.id]?.detail === detail) patch(p, { files, dataError: undefined })
  } catch (e) {
    if (get().pages[p.id]?.detail === detail) patch(p, { dataError: message(e) })
  }
}
const pendingReads = new Map<string, { promise: Promise<void>; again: boolean }>()
export function refresh(id: string) {
  const instance = page(id).instance
  const pending = pendingReads.get(instance)
  if (pending) {
    pending.again = true
    return pending.promise
  }
  const task = { again: false, promise: Promise.resolve() }
  pendingReads.set(instance, task)
  task.promise = (async () => {
    do {
      task.again = false
      await refreshOnce(id)
    } while (task.again && get().pages[id]?.instance === instance)
  })().finally(() => pendingReads.delete(instance))
  return task.promise
}
async function refreshOnce(id: string) {
  const p = page(id)
  const key = p.instance
  const seq = (reads.get(key) ?? 0) + 1
  reads.set(key, seq)
  const workspaceRef = get().root!
  const live = () => reads.get(key) === seq && get().pages[id]?.instance === key
  try {
    const detail = await api().open({ workspaceRef, id })
    if (!live()) return
    patch(p, {
      detail,
      dataError: undefined,
      notice: undefined,
    })
    const tab = useTabStore
      .getState()
      .tabs.find(
        (t) =>
          t.capabilityId === id &&
          t.workspaceRef &&
          sameWorkspaceIdentity(t.workspaceRef, workspaceRef),
      )
    if (tab && tab.title !== detail.name) useTabStore.getState().updateTabTitle(tab.id, detail.name)
    const now = get().pages[id]
    if (detail.status !== 'ready') {
      if (!detail.designRunning && detail.status !== 'changed' && !now.view?.preview) {
        patch(p, { view: undefined, files: [] })
        if (now.view)
          void api()
            .unmount(target(p))
            .catch(() => {})
      }
      return
    }
    if (workspaceRef.kind === 'local' || now.view) void dataFiles(p)
    if (now.view || now.loading) return
    patch(p, { loading: true })
    try {
      const view = await api().mount(target(p))
      if (live() && get().pages[id]?.detail?.status === 'ready') {
        viewChanged(p, view)
        if (workspaceRef.kind === 'remote') void dataFiles(p)
      }
    } finally {
      patch(p, { loading: false })
    }
  } catch (e) {
    if (!live() || get().pages[id]?.view?.offlineAsOf) return
    if (get().pages[id]?.view && workspaceRef.kind === 'local')
      void api()
        .unmount(target(p))
        .catch(() => {})
    patch(p, {
      notice: message(e),
      detail: undefined,
      ...(workspaceRef.kind === 'local' ? { view: undefined } : {}),
    })
  }
}

export function openCapability(
  root: ProjectRef,
  item: CapabilitySummaryDto,
  created = false,
  requestedMode?: CapabilityMode,
) {
  if (!get().root || !sameWorkspaceIdentity(root, get().root!)) return
  const p = page(item.id)
  if (created) patch(p, { mode: 'design' })
  set({ selected: item.id })
  useUIStore.getState().showPanel('custom-capability')
  useTabStore
    .getState()
    .openTab({ type: 'custom-capability', capabilityId: item.id, title: item.name, icon: '◇' })
  if (created)
    void showMode(item.id, 'design', { draft: item.description, submit: true, name: item.name })
  else if (requestedMode) void showMode(item.id, requestedMode, { name: item.name })
}

export function rememberSession(id: string, mode: CapabilityMode, conversationId: string) {
  const { sessions, pages } = get()
  const p = pages[id]
  if (p?.mode === mode) patch(p, { conversationId, pending: false })
  set({ sessions: { ...sessions, [id]: { ...sessions[id], [mode]: conversationId } } })
}
let switching = 0
export async function showMode(
  id: string,
  mode: CapabilityMode,
  options: Intent = {},
): Promise<AgentRequestStatus> {
  const p = get().pages[id]
  const intent = captureWorkbenchIntent()
  const ref = intent.target.ref
  const { activeTabId, tabs } = useTabStore.getState()
  if (
    !p ||
    ref.kind === 'global' ||
    !get().root ||
    !sameWorkspaceIdentity(ref, get().root!) ||
    tabs.find((t) => t.id === activeTabId)?.capabilityId !== id
  )
    return 'busy'
  if (ref.kind === 'remote' && !get().canUseAgent) return 'busy'
  if (options.fromPage && p.pending) return 'busy'
  const seq = ++switching
  const originalView = p.view?.generation
  const current = () =>
    seq === switching &&
    intent.current() &&
    (!options.fromPage || get().pages[id]?.view?.generation === originalView) &&
    get().pages[id]?.instance === p.instance &&
    get().pages[id].mode === mode
  patch(p, {
    mode,
    pending: true,
    request: seq,
    conversationId: p.mode === mode ? p.conversationId : undefined,
  })
  try {
    const name = options.name ?? p.detail?.name ?? get().items.find((t) => t.id === id)?.name ?? id
    return await ProjectSessionPort.selectCapability(
      ref,
      id,
      mode,
      name,
      options,
      current,
      (sid) => rememberSession(id, mode, sid),
      (notice) => patch(p, { notice }),
    )
  } catch (e) {
    patch(p, { notice: message(e) })
    return 'busy'
  } finally {
    if (get().pages[id]?.request === seq) patch(p, { pending: false })
  }
}

export function showDialog(id: string, action: DialogAction) {
  set({ dialog: { id, action } })
}
export function closeDialog() {
  set({ dialog: undefined })
}
export function dismiss(id: string) {
  const p = get().pages[id]
  if (p) patch(p, { notice: undefined })
}
export function selectFile(id: string, path: string) {
  const p = get().pages[id]
  if (p?.view)
    void api()
      .setState({
        ...target(p),
        patch: {
          selection: { id: path.slice(-200), title: path.split('/').pop()!.slice(0, 200), path },
        },
      })
      .catch((e) => patch(p, { notice: message(e) }))
}

function listen(root: ProjectRef) {
  const offList = api().onChanged((event) => {
    if (!sameWorkspaceIdentity(event.workspaceRef, root)) return
    const p = event.id && Object.hasOwn(get().pages, event.id) ? get().pages[event.id] : undefined
    if (event.reason === 'removed' && get().homeId === event.id) {
      homeRevision++
      set({ homeId: null, temporaryDefault: false })
      useToastStore.getState().show('首页能力已删除，已恢复默认首页', 'success')
    }
    if (p && event.reason === 'unmounted') patch(p, { view: undefined })
    if (event.reason === 'files') {
      if (p) void dataFiles(p)
      return
    }
    if (event.reason === 'offline') {
      listing++
      for (const p of Object.values(get().pages))
        reads.set(p.instance, (reads.get(p.instance) ?? 0) + 1)
      set({ offline: true, canUseAgent: false })
      return
    }
    if (event.reason === 'refresh' && root.kind === 'remote' && get().homeError) void readHome(root)
    void refreshCapabilityList()
    if (!event.id) for (const page of Object.values(get().pages)) void refresh(page.id)
    if (event.id && p) void refresh(event.id)
  })
  const offView = api().onViewChanged(({ workspaceRef, id, view }) => {
    const p = get().pages[id]
    if (sameWorkspaceIdentity(root, workspaceRef) && p?.instance === view.instance)
      viewChanged(p, view)
  })
  const offDesign = api().onDesignFinished(({ workspaceRef, id, changedData, notice }) => {
    const p = get().pages[id]
    if (sameWorkspaceIdentity(root, workspaceRef) && p)
      patch(p, {
        notice: [
          notice,
          changedData.length ? '运行期间以下业务文件有变化：' + changedData.join('、') : '',
        ]
          .filter(Boolean)
          .join(' '),
      })
  })
  const offFile = api().onOpenFile(async ({ workspaceRef, id, instance, generation, path }) => {
    const current = projectCurrent(root)
    const { openTarget } = await import('../workspace-open/open-home-target')
    const p = get().pages[id]
    if (
      !current() ||
      !sameWorkspaceIdentity(workspaceRef, root) ||
      p?.instance !== instance ||
      p.view?.generation !== generation ||
      p.view.offlineAsOf
    )
      return
    await openTarget(root, path, true).catch(() =>
      useToastStore.getState().show('打开项目文件失败', 'error'),
    )
  })
  const offRequest = api().onAgentRequest(
    async ({ workspaceRef, id, instance, requestId, message, selection, submit }) => {
      if (!sameWorkspaceIdentity(root, workspaceRef) || get().pages[id]?.instance !== instance)
        return
      const page = get().pages[id]
      const { tabs, activeTabId } = useTabStore.getState()
      const tab = tabs.find((t) => t.id === activeTabId)
      if (
        get().homeId === id &&
        !get().temporaryDefault &&
        (!tab || tab.type === 'workspace-home') &&
        page.detail &&
        !page.view?.offlineAsOf
      )
        openCapability(root, page.detail)
      const status = await showMode(id, 'work', {
        draft:
          message +
          (root.kind === 'local' && selection
            ? '\n当前选区（项目资料）：' + JSON.stringify(selection)
            : ''),
        submit,
        fromPage: true,
      })
      await api()
        .ackAgentRequest({ workspaceRef, id, requestId, status })
        .catch(() => {})
    },
  )
  let lastFocus = 0
  const focus = () => {
    if (root.kind === 'remote' && Date.now() - lastFocus < 10000) return
    lastFocus = Date.now()
    void refreshCapabilityList()
    // Blocked definitions have no active native file watcher.
    for (const p of Object.values(get().pages))
      if ((root.kind === 'remote' || !p.view || get().homeId === p.id) && !p.loading)
        void refresh(p.id)
  }
  window.addEventListener('focus', focus)
  return () => {
    offList()
    offView()
    offDesign()
    offFile()
    offRequest()
    window.removeEventListener('focus', focus)
  }
}
function refreshRemoteCapabilities() {
  const { root, pages, homeError } = get()
  if (root?.kind !== 'remote') return
  if (homeError) void readHome(root)
  void refreshCapabilityList()
  for (const p of Object.values(pages)) void refresh(p.id)
}
export async function reconnectHome() {
  const { root } = get()
  if (root?.kind !== 'remote') return
  const current = projectCurrent(root)
  try {
    if (root.transport === 'codexhost') {
      const { checkHostNow } = await import('../codexhost-workspace/host-connection')
      if (!current()) return
      const error = await checkHostNow(root.endpointId)
      if (error) throw Error(error)
    } else {
      const account = useCclinkStore.getState()
      if (account.realtime.state !== 'online') await account.connectRealtime()
      if (current()) await account.refreshServers(true)
    }
  } catch (e) {
    if (current()) useToastStore.getState().show(message(e), 'error')
  } finally {
    if (current()) {
      void useWorkspaceStore.getState().refreshRemoteStatus()
      refreshRemoteCapabilities()
    }
  }
}
function release(p: Page) {
  reads.delete(p.instance)
  void api()
    .unmount(target(p))
    .catch(() => {})
}
export function useCapabilityWorkspace(active: Tab | undefined, tabs: Tab[]) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const canUseAgent = useCapabilities((s) => s.canUseAgent)
  const generation = useWorkspaceStore((s) => s.generation)
  const root = ref.kind === 'global' ? undefined : ref
  const supported = useHomeSupported()
  const account = useCclinkStore((s) =>
    root?.kind === 'remote' && root.transport === 'cclink' ? s.session.user?.id : undefined,
  )
  useRemoteRecovery(root?.kind === 'remote' ? root : null, refreshRemoteCapabilities)
  const homeId = useCapabilities((s) => s.homeId)
  useEffect(() => {
    set({
      root,
      items: [],
      homeId: undefined,
      offline: false,
      homeError: undefined,
      choosing: undefined,
      savingHome: false,
      temporaryDefault: false,
      focusHome: false,
      canUseAgent: undefined,
      pages: {},
      sessions: {},
      sessionRead: undefined,
      selected: undefined,
      warning: undefined,
      dialog: undefined,
    })
    if (!root) return
    const off = listen(root)
    void refreshCapabilityList()
    return () => {
      off()
      homeRevision++
      listing++
      switching++
      Object.values(get().pages).forEach(release)
    }
  }, [root, generation, account])
  useEffect(() => {
    if (root && supported) void readHome(root)
    else set({ homeId: undefined })
    return () => {
      homeRevision++
    }
  }, [root, generation, supported, account])
  useEffect(() => {
    if (!root) return
    const pages = { ...get().pages }
    let removed = false
    for (const p of Object.values(pages))
      if (
        p.id !== get().homeId &&
        !tabs.some(
          (t) =>
            t.capabilityId === p.id &&
            t.workspaceRef &&
            sameWorkspaceIdentity(t.workspaceRef, root),
        )
      ) {
        release(p)
        delete pages[p.id]
        removed = true
      }
    if (removed) set({ pages, selected: pages[get().selected ?? '']?.id })
  }, [root, tabs, homeId])
  const id =
    active?.type === 'custom-capability' &&
    active.workspaceRef &&
    root &&
    sameWorkspaceIdentity(active.workspaceRef, root)
      ? active.capabilityId
      : undefined
  useEffect(() => {
    if (!root || !id) return
    const p = page(id)
    set({ selected: id })
    useUIStore.getState().showPanel('custom-capability')
    void refresh(id)
    if (!p.pending || p.request !== switching) {
      if (root.kind === 'local') void showMode(id, 'work')
      else if (canUseAgent && get().canUseAgent) void showMode(id, p.mode)
    }
  }, [root, generation, id, canUseAgent, account])
}

export async function previewSnapshot(id: string, snapshotId?: string) {
  const p = get().pages[id]
  if (!p) throw Error('请先打开能力')
  if (!p.view && snapshotId) {
    viewChanged(p, await api().mount({ ...target(p), preview: snapshotId }))
    return
  }
  if (!snapshotId && p.detail?.status !== 'ready') {
    await api().unmount(target(p))
    patch(p, { view: undefined })
    await refresh(id)
    return
  }
  await api().preview({ ...target(p), snapshotId })
}

export async function runCapabilityAction(
  ref: RemoteWorkspaceRef,
  action: CapabilityAction,
  sent?: () => void,
) {
  const intent = captureWorkbenchIntent(ref)
  const current = projectCurrent(ref)
  const check = () => {
    if (!current()) throw Error('项目或账号已切换')
  }

  const detail = await runChange(ref, {
    plan: { scope: 'capability', action },
    sent,
    bound: (id, session) => {
      const page = get().pages[id]
      if (page && intent.current()) patch(page, { mode: 'design' })
      rememberSession(id, 'design', session)
    },
  })
  check()
  if (detail && get().pages[detail.id]?.view?.preview) await previewSnapshot(detail.id)
  check()
  await refreshCapabilityList()
  check()
  return detail
}
