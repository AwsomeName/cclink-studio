import type { CapabilityInputs } from '@shared/ipc/custom-capability-contract'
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
import { useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import {
  RemoteDeliveryUnknown,
  dispatchRemote,
  waitForRemote,
  type Receipt,
} from '../remote-session/remote-session-command'
import { useCclinkStore } from '../../stores/cclink-store'
import { remoteTarget, selectCapabilitySession, type Intent } from './capability-session-port'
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
  const sequence = ++listing
  try {
    const { items, truncated, canUseAgent } = await api().list({ workspaceRef })
    if (listing !== sequence || get().root !== workspaceRef) return
    // Rehydrate the persisted bindings even when no capability page has been opened.
    const sessions: ReturnType<typeof get>['sessions'] = {}
    if (workspaceRef.kind === 'remote') {
      await Promise.all(
        items.map(async ({ id }) => {
          for (const mode of ['design', 'work'] as const) {
            const { conversationId } = await api().session({ workspaceRef, id, mode })
            if (conversationId) sessions[id] = { ...sessions[id], [mode]: conversationId }
          }
        }),
      )
    }
    if (listing === sequence && get().root === workspaceRef)
      set({
        items,
        canUseAgent,
        ...(workspaceRef.kind === 'remote' && { sessions: { ...sessions, ...get().sessions } }),
        warning: truncated ? '能力数量超过上限，已截断' : undefined,
      })
  } catch (e) {
    if (listing === sequence) set({ warning: message(e), canUseAgent: false })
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
      ...(workspaceRef.kind === 'remote' ? { notice: undefined } : {}),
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
      if (!detail.designRunning && workspaceRef.kind === 'local') {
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
    if (live())
      patch(p, {
        notice: message(e),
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
    return await selectCapabilitySession(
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
    if (p && event.reason === 'unmounted') patch(p, { view: undefined })
    if (event.reason === 'files') {
      if (p) void dataFiles(p)
      return
    }
    if (event.reason === 'offline') {
      set({ canUseAgent: false })
      return
    }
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
  const offRequest = api().onAgentRequest(
    async ({ workspaceRef, id, instance, requestId, message, selection, submit }) => {
      if (!sameWorkspaceIdentity(root, workspaceRef) || get().pages[id]?.instance !== instance)
        return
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
      if ((root.kind === 'remote' || !p.view) && !p.loading) void refresh(p.id)
  }
  window.addEventListener('focus', focus)
  return () => {
    offList()
    offView()
    offDesign()
    offRequest()
    window.removeEventListener('focus', focus)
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
  useEffect(() => {
    set({
      root,
      items: [],
      canUseAgent: undefined,
      operation: undefined,
      sending: false,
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
      listing++
      switching++
      Object.values(get().pages).forEach(release)
    }
  }, [root, generation])
  useEffect(() => {
    if (!root) return
    const pages = { ...get().pages }
    let removed = false
    for (const p of Object.values(pages))
      if (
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
  }, [root, tabs])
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
  }, [root, generation, id, canUseAgent])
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
  action: CapabilityInputs['plan']['action'],
  sent?: () => void,
) {
  const intent = captureWorkbenchIntent(ref)
  const account = useCclinkStore.getState().session.user?.id
  const current = () =>
    intent.workspaceCurrent() &&
    (ref.transport !== 'cclink' || account === useCclinkStore.getState().session.user?.id)
  const check = () => {
    if (!current()) throw Error('项目或账号已切换')
  }
  const update = (operation: string) => {
    if (current()) set({ operation })
  }
  check()
  if (get().sending) throw Error('请先核对上一次能力操作')
  set({ sending: true, operation: '正在准备远端操作…' })
  let unknown = false
  let submitted = false
  try {
    const plan = await api().plan({ workspaceRef: ref, action })
    check()
    const { conversationId } = await api().session({
      workspaceRef: ref,
      id: plan.id,
      mode: 'design',
    })
    check()
    const receipt: Receipt = { marker: plan.marker }
    try {
      await dispatchRemote(
        ref,
        remoteTarget(conversationId, plan.id, 'design', plan.name),
        plan.text,
        check,
        (session, turn) => {
          check()
          Object.assign(receipt, { session, turn })
          const page = get().pages[plan.id]
          if (page && intent.current()) patch(page, { mode: 'design' })
          rememberSession(plan.id, 'design', session)
        },
        () => {
          check()
          submitted = true
          update('已发送')
          sent?.()
        },
      )
    } catch (error) {
      if (!submitted || !(error instanceof RemoteDeliveryUnknown)) throw error
      unknown = true
    }
    check()
    if (!unknown)
      unknown = (await waitForRemote(ref, receipt, check, update, undefined, true)) === 'unknown'
    check()
    update(unknown ? '投递结果未知，正在核对，未重发' : '正在核对')
    const detail = await api().verify({ workspaceRef: ref, marker: plan.marker })
    check()
    if (detail && get().pages[detail.id]?.view?.preview) await previewSnapshot(detail.id)
    await refreshCapabilityList()
    check()
    update(action.type === 'restore' ? '已完成 · 已恢复远端' : '已完成 · 已回读核对')
    return detail
  } catch (error) {
    update((unknown ? '投递结果未知，未重发 · ' : '失败 · ') + message(error))
    throw error
  } finally {
    if (current()) set({ sending: false })
  }
}
