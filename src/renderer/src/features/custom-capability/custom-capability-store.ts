import { useEffect } from 'react'
import { create } from 'zustand'
import type {
  CapabilityDetailDto,
  CapabilitySummaryDto,
  CapabilityMode,
  CapabilityViewDto,
  CapabilityDataFileDto,
  AgentRequestStatus,
} from '@shared/ipc/custom-capability'
import type { Tab } from '../../types'
import { useAgentStore, useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { belongsToProject } from '../agent-conversations/project-conversations'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'

type Page = {
  id: string
  instance: string
  detail?: CapabilityDetailDto
  view?: CapabilityViewDto
  files: CapabilityDataFileDto[]
  mode: CapabilityMode
  conversationId?: string
  notice?: string
  pending?: boolean
  loading?: boolean
  dataError?: string
  request?: number
}
export type DialogAction = 'rename' | 'remove' | 'snapshots' | 'data' | 'source'
interface Projection {
  root?: string
  items: CapabilitySummaryDto[]
  warning?: string
  selected?: string
  pages: Record<string, Page>
  sessions: Record<string, Partial<Record<CapabilityMode, string>>>
  dialog?: { id: string; action: DialogAction }
}
export const useCapabilities = create<Projection>(() => ({ items: [], pages: {}, sessions: {} }))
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
  return { workspacePath: get().root!, id: p.id, instance: p.instance }
}
let listing = 0
async function list() {
  const workspacePath = get().root
  if (!workspacePath) return
  const sequence = ++listing
  try {
    const { items, truncated } = await api().list({ workspacePath })
    if (listing === sequence && get().root === workspacePath)
      set({ items, warning: truncated ? '能力数量超过上限，已截断' : undefined })
  } catch (e) {
    if (listing === sequence) set({ warning: message(e) })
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
  const i = { workspacePath: get().root!, id: p.id }
  const detail = get().pages[p.id]?.detail
  if (detail?.status !== 'ready') return
  try {
    const files = await api().dataFiles(i)
    if (get().pages[p.id]?.detail === detail) patch(p, { files, dataError: undefined })
  } catch (e) {
    if (get().pages[p.id]?.detail === detail) patch(p, { dataError: message(e) })
  }
}
export async function refresh(id: string) {
  const p = page(id)
  const key = p.instance
  const seq = (reads.get(key) ?? 0) + 1
  reads.set(key, seq)
  const workspacePath = get().root!
  const live = () => reads.get(key) === seq && get().pages[id]?.instance === key
  try {
    const detail = await api().open({ workspacePath, id })
    if (!live()) return
    patch(p, { detail, dataError: undefined })
    const tab = useTabStore
      .getState()
      .tabs.find(
        (t) =>
          t.capabilityId === id &&
          t.workspaceRef?.kind === 'local' &&
          t.workspaceRef.path === workspacePath,
      )
    if (tab && tab.title !== detail.name) useTabStore.getState().updateTabTitle(tab.id, detail.name)
    const now = get().pages[id]
    if (detail.status !== 'ready') {
      if (!detail.designRunning) {
        patch(p, { view: undefined, files: [] })
        if (now.view)
          void api()
            .unmount(target(p))
            .catch(() => {})
      }
      return
    }
    void dataFiles(p)
    if (now.view || now.loading) return
    patch(p, { loading: true })
    try {
      const view = await api().mount(target(p))
      if (get().pages[id]?.detail?.status === 'ready') viewChanged(p, view)
    } finally {
      patch(p, { loading: false })
    }
  } catch (e) {
    if (live()) patch(p, { notice: message(e), view: undefined })
  }
}

export function openCapability(
  root: string,
  item: CapabilitySummaryDto,
  created = false,
  requestedMode?: CapabilityMode,
) {
  if (root !== get().root) return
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

type Intent = {
  name?: string
  draft?: string
  submit?: boolean
  replace?: boolean
  fromPage?: boolean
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
    ref.kind !== 'local' ||
    ref.path !== get().root ||
    tabs.find((t) => t.id === activeTabId)?.capabilityId !== id
  )
    return 'busy'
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
  const input = { workspacePath: ref.path, id, mode }
  try {
    let conversationId = options.replace ? null : (await api().session(input)).conversationId
    if (!current()) return 'busy'
    const agent = useAgentStore.getState()
    if (!conversationId) {
      const name =
        options.name ?? p.detail?.name ?? get().items.find((t) => t.id === id)?.name ?? id
      conversationId = agent.createConversation({
        runtime: createConversationRuntimeForWorkspace(ref),
        runtimeBinding: agent.conversations[agent.activeConversationId]?.runtimeBinding ?? {
          kind: 'codex',
        },
        activate: false,
      })
      useAgentStore
        .getState()
        .renameConversation(conversationId, name + (mode === 'design' ? ' · 定制' : ' · 工作'))
      await api().bindSession({ ...input, conversationId, replace: !!options.replace })
      if (!current()) return 'busy'
    }
    const chat = useAgentStore.getState().conversations[conversationId]
    if (!chat || !belongsToProject(chat, ref)) throw Error('会话归属已变化，请新开会话')
    patch(p, { conversationId, pending: false })
    const { sessions } = get()
    set({ sessions: { ...sessions, [id]: { ...sessions[id], [mode]: conversationId } } })
    if (
      options.fromPage &&
      !options.submit &&
      (chat.activeRunId || chat.loading || chat.queuedMessages?.length)
    )
      return 'busy'
    useAgentStore.getState().switchConversation(conversationId)
    useUIStore.getState().setAgentContentMode('chat')
    useUIStore.getState().setAgentPanelMode('right', 'user')
    const text = options.draft?.trim()
    if (!text) return 'drafted'
    if (chat.input.trim() && chat.input.trim() !== text) {
      patch(p, { notice: '已有草稿，未覆盖。请先处理草稿。' })
      return 'draft-exists'
    }
    if (!options.submit) {
      useAgentStore.getState().setInput(text, conversationId)
      return 'drafted'
    }
    try {
      const result = await createConversationRunController({ conversationId }).send(text)
      if (result.status === 'accepted' || result.status === 'queued') return 'submitted'
      throw Error(result.status === 'failed' ? result.error : '发送未开始，已保留草稿')
    } catch (error) {
      const state = useAgentStore.getState()
      if (state.conversations[conversationId]?.input === '') state.setInput(text, conversationId)
      patch(p, { notice: message(error) })
      return 'drafted'
    }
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

function listen(root: string) {
  const offList = api().onChanged((event) => {
    if (event.workspacePath !== root) return
    const p = event.id && Object.hasOwn(get().pages, event.id) ? get().pages[event.id] : undefined
    if (p && event.reason === 'unmounted') patch(p, { view: undefined })
    if (event.reason === 'files') {
      if (p) void dataFiles(p)
      return
    }
    void list()
    if (event.id && p) void refresh(event.id)
  })
  const offView = api().onViewChanged(({ workspacePath, id, view }) => {
    const p = get().pages[id]
    if (root === workspacePath && p?.instance === view.instance) viewChanged(p, view)
  })
  const offDesign = api().onDesignFinished(({ workspacePath, id, changedData, notice }) => {
    const p = get().pages[id]
    if (root === workspacePath && p)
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
    async ({ workspacePath, id, instance, requestId, message, selection, submit }) => {
      if (root !== workspacePath || get().pages[id]?.instance !== instance) return
      const status = await showMode(id, 'work', {
        draft: message + (selection ? '\n当前选区（项目资料）：' + JSON.stringify(selection) : ''),
        submit,
        fromPage: true,
      })
      await api()
        .ackAgentRequest({ workspacePath, id, requestId, status })
        .catch(() => {})
    },
  )
  const focus = () => {
    void list()
    // Blocked definitions have no active native file watcher.
    for (const p of Object.values(get().pages)) if (!p.view && !p.loading) void refresh(p.id)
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
  const generation = useWorkspaceStore((s) => s.generation)
  const root = ref.kind === 'local' ? ref.path : undefined
  useEffect(() => {
    set({
      root,
      items: [],
      pages: {},
      sessions: {},
      selected: undefined,
      warning: undefined,
      dialog: undefined,
    })
    if (!root) return
    const off = listen(root)
    void list()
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
            t.workspaceRef?.kind === 'local' &&
            t.workspaceRef.path === root,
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
    active.workspaceRef?.kind === 'local' &&
    active.workspaceRef.path === root
      ? active.capabilityId
      : undefined
  useEffect(() => {
    if (!root || !id) return
    const p = page(id)
    set({ selected: id })
    useUIStore.getState().showPanel('custom-capability')
    void refresh(id)
    if (!p.pending || p.request !== switching) void showMode(id, 'work')
  }, [root, generation, id])
}
