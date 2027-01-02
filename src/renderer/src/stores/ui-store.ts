import { findFixedSpaceRoleByPath } from '@shared/fixed-spaces'
import { useFixedSpacesStore } from '../features/workspace-open/fixed-spaces-state'
import { navigationScope } from '../features/workspace-open/use-project-navigation-scope'
import {
  defaultCapabilities,
  readCapabilities,
  setCapabilityVisible,
  migratePanelId,
  type CapabilityLayout,
} from './capability-layout'
import { useToastStore } from '../components/common/Toast'
import { create } from 'zustand'
import type { ActivityPanel } from '../types'
import {
  promotionStages,
  promotionPanel,
  promotionPage,
  panelForStage,
} from '../features/promotion/promotion-stages'
import {
  getWorkspaceStateOwnerKey,
  isWorkspaceStateRestoring,
  persistWorkspaceSectionNow,
  WorkspaceStatePersistenceError,
} from '../utils/workspace-state'
import {
  captureActiveWorkspaceTarget,
  useWorkspaceStore,
  isWorkspaceTargetCurrent,
  type WorkspaceTarget,
} from './workspace-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import {
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_AGENT_PANEL_WIDTH,
  MAX_AGENT_PANEL_WIDTH,
} from '../utils/panel-layout'
import { recordRendererDiagnosticLog } from '../features/diagnostics/renderer-diagnostic-log'
import {
  DEFAULT_AGENT_LIST_WIDTH,
  MIN_AGENT_LIST_WIDTH,
  MAX_AGENT_LIST_WIDTH,
  type AgentContentMode,
} from '../utils/agent-navigation-layout'

export type AgentPanelMode = 'center' | 'right' | 'hidden'

/** 右侧“其他会话动态”摘要里的三种状态，点它会在右侧会话列表里只看这一类。 */
export type SessionActivityFilter = '待确认' | '运行中' | '新完成'
type VisibleAgentPanelMode = Exclude<AgentPanelMode, 'hidden'>
export type AgentPanelModeSource = 'system' | 'user'
export type WorkContext =
  | 'empty'
  | 'browser'
  | 'editor'
  | 'android'
  | 'preview'
  | 'settings'
  | 'data-source'

export type WorkModeKey = ActivityPanel | `custom:${string}`
export interface WorkspaceLayoutSnapshot {
  capabilities: CapabilityLayout
  /** Serialized projection for old Studio versions. Never used for display. */
  hiddenWorkModes: WorkModeKey[]
  /** 当前激活的 Activity Bar 面板 */
  activePanel: ActivityPanel
  /** 侧栏是否展开 */
  sidebarVisible: boolean
  /** Agent 面板是否展开 */
  agentPanelVisible: boolean
  /** 侧栏宽度 (px) */
  sidebarWidth: number
  /** null follows the panel default (collapsed on the diary overview). */
  leftSessionsExpanded: boolean | null
  leftSessionsHeight: number
  /** The strip of delegated tasks above a conversation shows only its summary. */
  delegatedTasksCollapsed: boolean
  /** Local display only. Delegation remains owned by the backend. */
  independentSessions: Record<string, number>
  sessionPins: Record<string, number>
  /** Preferred shortcut viewport in px. null keeps the automatic row limit. */
  shortcutHeight: number | null
  /** Agent 面板宽度 (px) */
  agentPanelWidth: number
  agentContentMode: AgentContentMode
  agentListWidth: number
  /** Agent 面板布局：居中入口 / 右侧协作 / 隐藏 */
  agentPanelMode: AgentPanelMode
  /** 最近一次可见布局，用于快照兼容与诊断；重新展开时以当前入口指定布局为准。 */
  agentPanelLastVisibleMode: VisibleAgentPanelMode | null
  /** 布局来源：system 可自动切换，user 代表用户手动选择后锁定 */
  agentPanelModeSource: AgentPanelModeSource
}

type HubPanel = 'workspace-home' | 'files' | 'search'
interface UIState extends WorkspaceLayoutSnapshot {
  /** Temporary panel in project management; never overwrite the project's panel preference. */
  hubPanel: HubPanel
  setHubPanel: (panel: HubPanel) => void
  /** Transient; narrow-window presentation must not overwrite the user's layout preference. */
  agentDrawerOpen: boolean
  /** 顶栏「项目导览」：正在看项目导览时收起左栏；否则展开并切到项目导览。 */
  toggleProjectNav: (inHub?: boolean) => void
  /** 展开左栏并落到项目导览；当前是子面板时回到项目首页导览。 */
  showProjectNav: (inHub?: boolean) => void
  setAgentDrawerOpen: (open: boolean) => void
  setCapabilityLayout: (layout: CapabilityLayout) => void
  pinCapability: (id: string, pinned: boolean) => void
  // --- Actions ---
  setActivePanel: (panel: ActivityPanel) => void
  /** 程序化展示面板；与 Activity Bar 的再次点击折叠语义分离。 */
  showPanel: (panel: ActivityPanel, source?: 'user') => void
  toggleSidebar: () => void
  hideSidebar: () => void
  toggleAgentPanel: (preferredMode?: VisibleAgentPanelMode) => void
  setAgentPanelMode: (mode: AgentPanelMode, source?: AgentPanelModeSource) => void
  applySystemWorkContext: (context: WorkContext) => void
  resetAgentLayout: () => void
  setIndependentSessions: (keys: readonly string[], at: number | null) => void
  setSessionPin: (key: string, order: number | null) => void
  setLeftSessionsExpanded: (expanded: boolean) => void
  setDelegatedTasksCollapsed: (collapsed: boolean) => void
  setLeftSessionsHeight: (height: number) => void
  setShortcutHeight: (height: number | null) => void
  setSidebarWidth: (width: number) => void
  setAgentPanelWidth: (width: number) => void
  setAgentListWidth: (width: number) => void
  setAgentContentMode: (mode: AgentContentMode) => void
  /**
   * 会话列表回到右栏（ADR 0042，2026-12-05）：在 Agent 所在的位置原位显示本项目的会话列表，
   * 可带一个状态筛选。Agent 在中间时就在中间显示。
   */
  showAgentSessions: (filter?: SessionActivityFilter | null) => void
  /**
   * 顶栏「会话列表」：显示列表时再点收起 Agent；否则展开并显示列表。
   * Agent 在中间且没有打开的 Tab（canCollapseCenter=false）时不收起，只回到对话。
   */
  toggleAgentSessions: (canCollapseCenter?: boolean) => void
  /**
   * 顶栏「当前会话」：显示对话时再点收起 Agent；否则展开并显示当前会话。
   * Agent 在中间且没有打开的 Tab（canCollapseCenter=false）时不收起。
   */
  toggleAgentChat: (canCollapseCenter?: boolean) => void
  hideAgentSessions: (displayedPanelWidth?: number) => void
  showAgentChat: () => void
  /** 会话列表的临时状态筛选（来自“其他会话动态”摘要），不持久化。 */
  sessionActivityFilter: SessionActivityFilter | null
  setSessionActivityFilter: (filter: SessionActivityFilter | null) => void
  /** 会话列表只看已归档的，不持久化。 */
  agentArchivedOnly: boolean
  setAgentArchivedOnly: (archivedOnly: boolean) => void
  /** 从主进程 WorkspaceState 恢复布局状态 */
  hydrateFromWorkspaceState: (value: unknown) => void
}

/** UI 状态默认值 */
export const UI_DEFAULTS: Readonly<WorkspaceLayoutSnapshot> = {
  capabilities: defaultCapabilities(),
  hiddenWorkModes: [],
  activePanel: 'workspace-home' as ActivityPanel,
  sidebarVisible: true,
  agentPanelVisible: true,
  sidebarWidth: 250,
  leftSessionsExpanded: null,
  leftSessionsHeight: 220,
  delegatedTasksCollapsed: false,
  independentSessions: {},
  sessionPins: {},
  shortcutHeight: null,
  agentPanelWidth: 350,
  agentContentMode: 'chat',
  agentListWidth: DEFAULT_AGENT_LIST_WIDTH,
  agentPanelMode: 'center' as AgentPanelMode,
  agentPanelLastVisibleMode: 'center' as VisibleAgentPanelMode | null,
  agentPanelModeSource: 'system' as AgentPanelModeSource,
}

/** 工作模式里可以收起的做法入口。 */
export const HIDEABLE_WORK_MODES = new Set<ActivityPanel>([
  'writing',
  'video-creation',
  'product-shape',
  'circuit-design',
  'production', // 保留旧项目的折叠偏好。
])

export function isHideableMode(key: unknown): key is WorkModeKey {
  return (
    typeof key === 'string' &&
    (HIDEABLE_WORK_MODES.has(key as ActivityPanel) ||
      /^custom:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key))
  )
}

const UI_STORAGE_KEY = 'cclink-studio-ui-state'
const VISIBLE_ACTIVITY_PANELS = new Set<ActivityPanel>([
  'frontend-hosting',
  'backend-hosting',
  'workspace-home',
  'company-workspace',
  'company-dashboards',
  'company-accounts',
  'handoffs',
  'project-bot',
  ...promotionStages.map((s) => s.panelId),
  'browser',
  'files',
  'data-sources',
  'video-creation',
  'production',
  'terminal',
  'operations',
  'scheduled-tasks',
  'writing',
  'product-shape',
  'circuit-design',
  'custom-capability',
  'affairs',
  'cclink',
])

function normalizeActivityPanel(panel: unknown): ActivityPanel {
  // 项目入口已由顶栏接管；旧快照统一落到文件侧栏。
  if (panel === 'projects') return 'files'
  // 左侧“通讯录 / 会话”已取消（ADR 0042）：旧入口不再恢复，Bot 使用独立的项目面板。
  if (panel === 'bots') return 'project-bot'
  if (panel === 'owner' || panel === 'sessions') return UI_DEFAULTS.activePanel
  // 「历史工作」入口已按做法拆进工作模式；旧快照落到「写作」。
  if (panel === 'short-work') return 'writing'
  if (typeof panel === 'string') panel = migratePanelId(panel)
  return typeof panel === 'string' && VISIBLE_ACTIVITY_PANELS.has(panel as ActivityPanel)
    ? (panel as ActivityPanel)
    : UI_DEFAULTS.activePanel
}

function normalizeStoredAgentPanelMode(value: unknown, storedVisible: unknown): AgentPanelMode {
  if (value === 'center' || value === 'right' || value === 'hidden') return value
  return value === undefined && storedVisible === false ? 'hidden' : UI_DEFAULTS.agentPanelMode
}

function normalizeStoredAgentPanelModeSource(
  value: unknown,
  storedVisible: unknown,
): AgentPanelModeSource {
  if (value === 'user' || value === 'system') return value
  return value === undefined && storedVisible === false ? 'user' : UI_DEFAULTS.agentPanelModeSource
}

function agentVisibleFromMode(mode: AgentPanelMode): boolean {
  return mode !== 'hidden'
}

function normalizeLastVisibleAgentPanelMode(value: unknown): VisibleAgentPanelMode | null {
  if (value === 'center' || value === 'right' || value === null) return value
  return UI_DEFAULTS.agentPanelLastVisibleMode
}

function normalizeWidth(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback
}

export const MIN_LEFT_SESSIONS_HEIGHT = 120
export const MIN_SHORTCUT_HEIGHT = 46

function normalizeShortcutHeight(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_SHORTCUT_HEIGHT
    ? Math.round(value)
    : null
}

function normalizePaneHeight(value: unknown, min: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.round(value))
    : fallback
}

/** 缺失快照和非法字段都从默认值恢复，绝不继承上一工作空间的布局。 */
function currentScope(): ReturnType<typeof navigationScope> {
  const { activeWorkspaceRef: ref, settingsSnapshot: snapshot } = useWorkspaceStore.getState()
  const role =
    ref.kind === 'local' &&
    findFixedSpaceRoleByPath(useFixedSpacesStore.getState().spaces, ref.path)
  if (role) return role === 'company' ? 'company' : 'other'
  return navigationScope(
    ref,
    ref.kind === 'local' &&
      snapshot?.workspacePath === ref.path &&
      (snapshot.status === 'saved' || snapshot.status === 'missing')
      ? snapshot.settings.type
      : undefined,
    false,
  )
}

function restoredPanel(
  panel: unknown,
  stage: unknown,
  scope: ReturnType<typeof navigationScope>,
): ActivityPanel {
  if (panel === 'article-publishing') {
    return scope === 'project' ? panelForStage('publish') : 'files'
  }
  if (panel === 'promotion' || promotionPanel(panel)) {
    if (scope !== 'project') return UI_DEFAULTS.activePanel
    return (
      promotionPanel(panel)?.panelId ?? promotionPage(stage)?.panelId ?? panelForStage('assets')
    )
  }
  if (panel === 'affairs') return 'workspace-home'
  if (panel === 'bots') return 'project-bot'
  return normalizeActivityPanel(panel)
}

function isSessionMarkKey(key: string) {
  try {
    const parts: unknown = JSON.parse(key)
    return (
      Array.isArray(parts) &&
      parts.length === 3 &&
      (parts[0] === null || typeof parts[0] === 'string') &&
      (parts[1] === null || typeof parts[1] === 'string') &&
      typeof parts[2] === 'string' &&
      parts[2].length > 0
    )
  } catch {
    return false
  }
}

function normalizeSessionMarks(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key, order]) =>
        isSessionMarkKey(key) &&
        Number.isSafeInteger(order) &&
        order > 0 &&
        order < Number.MAX_SAFE_INTEGER,
    ),
  )
}

export function normalizeWorkspaceLayout(
  value: unknown,
  scope: ReturnType<typeof navigationScope> = currentScope(),
): WorkspaceLayoutSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...UI_DEFAULTS }
  const parsed = value as Partial<UIState> & { promotionStage?: unknown }
  const mode = normalizeStoredAgentPanelMode(parsed.agentPanelMode, parsed.agentPanelVisible)
  const capabilities = readCapabilities(
    parsed.capabilities,
    Array.isArray(parsed.hiddenWorkModes)
      ? parsed.hiddenWorkModes
          .filter((key) => typeof key === 'string')
          .map(migratePanelId)
          .filter(isHideableMode)
      : undefined,
  )
  return {
    capabilities,
    hiddenWorkModes: capabilities.hidden.filter(isHideableMode),
    activePanel: restoredPanel(parsed.activePanel, parsed.promotionStage, scope),
    sidebarVisible:
      typeof parsed.sidebarVisible === 'boolean'
        ? parsed.sidebarVisible
        : UI_DEFAULTS.sidebarVisible,
    agentPanelVisible: agentVisibleFromMode(mode),
    leftSessionsExpanded:
      typeof parsed.leftSessionsExpanded === 'boolean' ? parsed.leftSessionsExpanded : null,
    delegatedTasksCollapsed: parsed.delegatedTasksCollapsed === true,
    sessionPins: normalizeSessionMarks(parsed.sessionPins),
    independentSessions: normalizeSessionMarks(parsed.independentSessions),
    shortcutHeight: normalizeShortcutHeight(parsed.shortcutHeight),
    leftSessionsHeight: normalizePaneHeight(
      parsed.leftSessionsHeight,
      MIN_LEFT_SESSIONS_HEIGHT,
      UI_DEFAULTS.leftSessionsHeight,
    ),
    sidebarWidth: normalizeWidth(
      parsed.sidebarWidth,
      MIN_SIDEBAR_WIDTH,
      MAX_SIDEBAR_WIDTH,
      UI_DEFAULTS.sidebarWidth,
    ),
    agentPanelWidth: normalizeWidth(
      parsed.agentPanelWidth,
      MIN_AGENT_PANEL_WIDTH,
      MAX_AGENT_PANEL_WIDTH,
      UI_DEFAULTS.agentPanelWidth,
    ),
    // 会话列表是临时视图：重新打开项目时右栏总是回到对话。
    agentContentMode: UI_DEFAULTS.agentContentMode,
    agentListWidth: normalizeWidth(
      parsed.agentListWidth,
      MIN_AGENT_LIST_WIDTH,
      MAX_AGENT_LIST_WIDTH,
      DEFAULT_AGENT_LIST_WIDTH,
    ),
    agentPanelMode: mode,
    agentPanelLastVisibleMode: normalizeLastVisibleAgentPanelMode(parsed.agentPanelLastVisibleMode),
    agentPanelModeSource: normalizeStoredAgentPanelModeSource(
      parsed.agentPanelModeSource,
      parsed.agentPanelVisible,
    ),
  }
}

export interface CapturedWorkspaceLayout {
  readonly target: WorkspaceTarget
  readonly ownerKey: string | null
  readonly snapshot: Readonly<WorkspaceLayoutSnapshot>
  readonly pendingPanel?: boolean
}

function captureLayout(state: WorkspaceLayoutSnapshot): CapturedWorkspaceLayout {
  const target = captureActiveWorkspaceTarget()
  const scope = currentScope()
  return Object.freeze({
    target: Object.freeze({ ...target, ref: Object.freeze({ ...target.ref }) }),
    ownerKey: getWorkspaceStateOwnerKey(),
    pendingPanel: !!pendingPanel,
    snapshot: Object.freeze(
      normalizeWorkspaceLayout(state, scope === 'pending' ? 'project' : scope),
    ),
  })
}

/** 唯一生产捕获入口：target 与当前 UI 在同一个同步调用栈形成。 */
export function captureWorkspaceLayout(): CapturedWorkspaceLayout {
  return captureLayout(useUIStore.getState())
}

/** 异步写入只消费捕获对象；不再读取当前工作空间或 UI。 */
export async function persistCapturedWorkspaceLayout(
  captured: CapturedWorkspaceLayout,
): Promise<void> {
  try {
    if (captured.pendingPanel) return
    if (isWorkspaceStateRestoring()) throw new Error('布局恢复期间不能写入')
    if (typeof window === 'undefined' || !window.cclinkStudio?.workspaceState?.setSection) {
      throw new Error('布局持久化不可用')
    }
    await persistWorkspaceSectionNow(
      'layout',
      captured.snapshot,
      workspaceRefKey(captured.target.ref),
      captured.ownerKey,
    )
  } catch (error) {
    recordRendererDiagnosticLog('warn', [
      '[WorkspaceLayout] persistence-failed',
      {
        workspaceKind: captured.target.ref.kind,
        generation: captured.target.generation,
        ownerScoped: captured.ownerKey !== null,
        code: error instanceof WorkspaceStatePersistenceError ? error.code : 'layout_write_failed',
      },
    ])
    throw error
  }
}

/** 在读取启动快照前捕获目标；迁移仅在整个 restore 成功且 guard 结束后完成。 */
export function createWorkspaceLayoutRestore(): {
  hydrate: (sections: Record<string, unknown>) => void
  complete: () => Promise<void>
} {
  const target = captureActiveWorkspaceTarget()
  const ownerKey = getWorkspaceStateOwnerKey()
  const isCurrent = (): boolean =>
    isWorkspaceTargetCurrent(target) && ownerKey === getWorkspaceStateOwnerKey()
  let legacyRaw: string | null = null
  let migrate: CapturedWorkspaceLayout | null = null
  let hydrated = false
  const clearLegacy = () => {
    try {
      if (localStorage.getItem(UI_STORAGE_KEY) === legacyRaw)
        localStorage.removeItem(UI_STORAGE_KEY)
    } catch {
      // 删除失败可在下次启动重试；WorkspaceState 永远优先。
    }
  }
  return {
    hydrate: (sections) => {
      if (!isCurrent()) return
      const hasLayout = Object.prototype.hasOwnProperty.call(sections, 'layout')
      let value = sections.layout
      try {
        legacyRaw =
          typeof localStorage === 'undefined' ? null : localStorage.getItem(UI_STORAGE_KEY)
        if (!hasLayout && legacyRaw) {
          const legacy: unknown = JSON.parse(legacyRaw)
          if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
            value = legacy
            migrate = Object.freeze({
              target,
              ownerKey,
              snapshot: Object.freeze(normalizeWorkspaceLayout(legacy)),
            })
          }
        }
      } catch {
        // 损坏的旧值不影响默认布局，也不删除兼容输入。
        legacyRaw = null
      }
      useUIStore.getState().hydrateFromWorkspaceState(value)
      hydrated = hasLayout || migrate !== null
    },
    complete: async () => {
      if (!hydrated || !legacyRaw || !isCurrent()) return
      if (migrate && pendingPanel) {
        pendingPanel.onSaved = clearLegacy
        return
      }
      if (migrate)
        await persistCapturedWorkspaceLayout({
          ...migrate,
          snapshot: { ...migrate.snapshot, activePanel: useUIStore.getState().activePanel },
        })
      clearLegacy()
    },
  }
}

/** 左栏的项目导览面板：项目首页导览，或公司空间的经营导览。 */
export function isProjectNavPanel(panel: ActivityPanel | HubPanel): boolean {
  return panel === 'workspace-home' || panel === 'company-workspace'
}

type PanelState = Pick<UIState, 'activePanel' | 'hubPanel'>
export function currentSidebarPanel(state: PanelState, inHub = false) {
  return inHub ? state.hubPanel : state.activePanel
}

/** 左栏此刻正显示项目导览（不含项目子面板）。 */
export function isViewingProjectNav(
  state: PanelState & Pick<UIState, 'sidebarVisible'>,
  inHub = false,
): boolean {
  return state.sidebarVisible && isProjectNavPanel(currentSidebarPanel(state, inHub))
}

function projectNavState(state: Pick<UIState, 'activePanel'>, inHub = false): Partial<UIState> {
  if (inHub) return { sidebarVisible: true, hubPanel: 'workspace-home' }
  return {
    sidebarVisible: true,
    activePanel: isProjectNavPanel(state.activePanel) ? state.activePanel : 'workspace-home',
  }
}

/** 顶栏开关键收起 Agent：保留当前内容页，下次 Cmd+J 原样展开。 */
function collapseAgentPanel(state: UIState): Partial<UIState> {
  return {
    agentPanelMode: 'hidden',
    agentPanelLastVisibleMode:
      state.agentPanelMode === 'hidden' ? state.agentPanelLastVisibleMode : state.agentPanelMode,
    agentPanelVisible: false,
    agentPanelModeSource: 'user',
    agentDrawerOpen: false,
    sessionActivityFilter: null,
  }
}

// Settings may arrive after layout hydration. Only replay the panel for the original activation.
let pendingPanel: ((() => void) & { onSaved?: () => void }) | undefined
function deferPanel(value: unknown) {
  const raw = (value as { activePanel?: unknown } | null)?.activePanel
  if (
    currentScope() !== 'pending' ||
    !(raw === 'promotion' || raw === 'article-publishing' || promotionPanel(raw))
  )
    return
  const target = captureActiveWorkspaceTarget()
  const cancel = () => {
    stop()
    pendingPanel = undefined
  }
  const stop = useWorkspaceStore.subscribe((state) => {
    if (state.committing) return
    if (!isWorkspaceTargetCurrent(target)) {
      cancel()
      return
    }
    if (currentScope() === 'pending') return
    useUIStore.setState({ activePanel: normalizeWorkspaceLayout(value).activePanel })
  })
  pendingPanel = cancel
}

export const useUIStore = create<UIState>((set) => ({
  ...UI_DEFAULTS,
  agentDrawerOpen: false,
  sessionActivityFilter: null,
  agentArchivedOnly: false,
  hubPanel: 'workspace-home',
  setHubPanel: (hubPanel) => set({ hubPanel }),
  toggleProjectNav: (inHub) => {
    pendingPanel?.()
    set((state) =>
      isViewingProjectNav(state, inHub) ? { sidebarVisible: false } : projectNavState(state, inHub),
    )
  },
  showProjectNav: (inHub) => {
    pendingPanel?.()
    set((state) => projectNavState(state, inHub))
  },

  setActivePanel: (panel) =>
    set((state) => {
      pendingPanel?.()
      const nextPanel = normalizeActivityPanel(panel)
      return {
        activePanel: nextPanel,
        // 点击已激活的面板 → 折叠侧栏；点击其他面板 → 展开侧栏
        sidebarVisible: state.activePanel === nextPanel ? !state.sidebarVisible : true,
      }
    }),

  showPanel: (panel, source) => {
    if (source !== 'user' && pendingPanel && promotionPanel(panel)) return
    pendingPanel?.()
    set({
      activePanel: normalizeActivityPanel(panel),
      sidebarVisible: true,
    })
  },

  toggleSidebar: () => set((state) => ({ sidebarVisible: !state.sidebarVisible })),
  hideSidebar: () => set({ sidebarVisible: false }),
  toggleAgentPanel: (preferredMode = 'right') =>
    set((state) => {
      const wasVisible = state.agentPanelMode !== 'hidden'
      const previousVisibleMode: VisibleAgentPanelMode | null = wasVisible
        ? (state.agentPanelMode as VisibleAgentPanelMode)
        : state.agentPanelLastVisibleMode
      const nextMode: AgentPanelMode = wasVisible ? 'hidden' : preferredMode
      return {
        agentPanelMode: nextMode,
        agentPanelLastVisibleMode: nextMode === 'hidden' ? previousVisibleMode : nextMode,
        agentPanelVisible: agentVisibleFromMode(nextMode),
        agentPanelModeSource: 'user',
      }
    }),
  setAgentPanelMode: (mode, source = 'user') =>
    set((state) => ({
      agentPanelMode: mode,
      agentPanelLastVisibleMode: mode === 'hidden' ? state.agentPanelLastVisibleMode : mode,
      agentPanelVisible: agentVisibleFromMode(mode),
      agentPanelModeSource: source,
    })),
  applySystemWorkContext: (context) =>
    set((state) => {
      const nextMode: AgentPanelMode = context === 'empty' ? 'center' : 'right'
      if (context === 'empty') {
        // 用户操作优先于自动落地页，避免项目切换的短暂空 Tab 覆盖顶栏按钮结果。
        if (state.agentPanelModeSource === 'user') return state
        return {
          agentPanelMode: 'center',
          agentPanelLastVisibleMode: 'center',
          agentPanelVisible: true,
          agentPanelModeSource: 'system',
        }
      }
      if (state.agentPanelModeSource === 'user') return state
      if (
        state.agentPanelMode === nextMode &&
        state.agentPanelVisible === agentVisibleFromMode(nextMode) &&
        state.agentPanelModeSource === 'system'
      )
        return state
      return {
        agentPanelMode: nextMode,
        agentPanelLastVisibleMode: nextMode,
        agentPanelVisible: agentVisibleFromMode(nextMode),
        agentPanelModeSource: 'system',
      }
    }),
  resetAgentLayout: () =>
    set({
      agentPanelMode: UI_DEFAULTS.agentPanelMode,
      agentPanelLastVisibleMode: UI_DEFAULTS.agentPanelLastVisibleMode,
      agentPanelVisible: agentVisibleFromMode(UI_DEFAULTS.agentPanelMode),
      agentPanelModeSource: 'system',
      agentPanelWidth: UI_DEFAULTS.agentPanelWidth,
      agentContentMode: UI_DEFAULTS.agentContentMode,
      agentListWidth: UI_DEFAULTS.agentListWidth,
      agentDrawerOpen: false,
    }),
  setShortcutHeight: (height) => set({ shortcutHeight: normalizeShortcutHeight(height) }),
  setIndependentSessions: (keys, at) =>
    set((state) => {
      if (keys.every((key) => (state.independentSessions[key] ?? null) === at)) return state
      const independentSessions = { ...state.independentSessions }
      for (const key of keys) {
        if (at === null) delete independentSessions[key]
        else independentSessions[key] = at
      }
      return { independentSessions }
    }),
  setSessionPin: (key, order) =>
    set((state) => {
      if ((state.sessionPins[key] ?? null) === order) return state
      const sessionPins = { ...state.sessionPins }
      if (order === null) delete sessionPins[key]
      else sessionPins[key] = order
      return { sessionPins }
    }),
  setLeftSessionsExpanded: (leftSessionsExpanded) => set({ leftSessionsExpanded }),
  setDelegatedTasksCollapsed: (delegatedTasksCollapsed) => set({ delegatedTasksCollapsed }),
  setLeftSessionsHeight: (height) =>
    set({
      leftSessionsHeight: normalizePaneHeight(
        height,
        MIN_LEFT_SESSIONS_HEIGHT,
        UI_DEFAULTS.leftSessionsHeight,
      ),
    }),
  setSidebarWidth: (width) =>
    set({
      sidebarWidth: normalizeWidth(
        width,
        MIN_SIDEBAR_WIDTH,
        MAX_SIDEBAR_WIDTH,
        UI_DEFAULTS.sidebarWidth,
      ),
    }),
  setAgentPanelWidth: (width) =>
    set({
      agentPanelWidth: normalizeWidth(
        width,
        MIN_AGENT_PANEL_WIDTH,
        MAX_AGENT_PANEL_WIDTH,
        UI_DEFAULTS.agentPanelWidth,
      ),
      agentPanelModeSource: 'user',
    }),
  setAgentListWidth: (width) =>
    set({
      agentListWidth: normalizeWidth(
        width,
        MIN_AGENT_LIST_WIDTH,
        MAX_AGENT_LIST_WIDTH,
        DEFAULT_AGENT_LIST_WIDTH,
      ),
    }),
  setAgentContentMode: (agentContentMode) => set({ agentContentMode, agentDrawerOpen: false }),
  setAgentDrawerOpen: (agentDrawerOpen) => set({ agentDrawerOpen }),
  showAgentSessions: (filter = null) =>
    set((state) => ({
      ...(state.agentPanelMode === 'center'
        ? {}
        : {
            agentPanelMode: 'right' as const,
            agentPanelLastVisibleMode: 'right' as const,
            agentPanelVisible: true,
            agentPanelModeSource: 'user' as const,
          }),
      agentContentMode: 'list',
      agentDrawerOpen: false,
      sessionActivityFilter: filter,
      // Opening the list starts on 全部会话; 已归档 is chosen inside the list each time.
      agentArchivedOnly: false,
    })),
  toggleAgentSessions: (canCollapseCenter = false) => {
    const state = useUIStore.getState()
    if (state.agentPanelMode === 'hidden' || state.agentContentMode !== 'list')
      state.showAgentSessions()
    // 中间入口背后没有打开的 Tab 时，再点只回到对话，不收成空白工作台。
    else if (state.agentPanelMode === 'center' && !canCollapseCenter) state.hideAgentSessions()
    else set(collapseAgentPanel)
  },
  toggleAgentChat: (canCollapseCenter = false) => {
    const state = useUIStore.getState()
    if (state.agentPanelMode === 'hidden' || state.agentContentMode !== 'chat')
      state.showAgentChat()
    else if (state.agentPanelMode === 'right' || canCollapseCenter) set(collapseAgentPanel)
  },
  hideAgentSessions: () =>
    set({ agentContentMode: 'chat', agentDrawerOpen: false, sessionActivityFilter: null }),
  setSessionActivityFilter: (sessionActivityFilter) => set({ sessionActivityFilter }),
  setAgentArchivedOnly: (agentArchivedOnly) => set({ agentArchivedOnly }),
  showAgentChat: () =>
    set((state) => ({
      ...(state.agentPanelMode === 'center'
        ? {}
        : {
            agentPanelMode: 'right' as const,
            agentPanelLastVisibleMode: 'right' as const,
            agentPanelVisible: true,
            agentPanelModeSource: 'user' as const,
          }),
      agentContentMode: 'chat',
      agentDrawerOpen: false,
      sessionActivityFilter: null,
    })),
  setCapabilityLayout: (capabilities) =>
    set({ capabilities, hiddenWorkModes: capabilities.hidden.filter(isHideableMode) }),
  pinCapability: (id, pinned) => {
    const ui = useUIStore.getState()
    ui.setCapabilityLayout(setCapabilityVisible(ui.capabilities, id, pinned))
  },
  hydrateFromWorkspaceState: (value) => {
    pendingPanel?.()
    set({
      ...normalizeWorkspaceLayout(value),
      agentDrawerOpen: false,
      sessionActivityFilter: null,
    })
    deferPanel(value)
  },
}))

useUIStore.subscribe((state, previous) => {
  const onSaved = pendingPanel?.onSaved
  if (pendingPanel && (state.activePanel !== previous.activePanel || currentScope() !== 'pending'))
    pendingPanel()
  if (
    isWorkspaceStateRestoring() ||
    pendingPanel ||
    typeof window === 'undefined' ||
    !window.cclinkStudio?.workspaceState?.setSection
  )
    return
  const captured = captureLayout(state)
  const saved = persistCapturedWorkspaceLayout(captured).then(onSaved)
  void saved.catch(() => {
    const current = () =>
      isWorkspaceTargetCurrent(captured.target) && captured.ownerKey === getWorkspaceStateOwnerKey()
    for (const field of ['independentSessions', 'sessionPins'] as const) {
      if (
        state[field] === previous[field] ||
        !current() ||
        state[field] !== useUIStore.getState()[field]
      )
        continue
      const message =
        field === 'sessionPins'
          ? '会话置顶顺序未保存，当前窗口仍保留'
          : '会话层级未保存，当前窗口仍保留'
      useToastStore.getState().show(message, 'error', {
        action: {
          label: '重试',
          run: () => {
            if (current()) useUIStore.setState((s) => ({ [field]: { ...s[field] } }))
          },
        },
      })
      return
    }
    if (
      state.capabilities === previous.capabilities ||
      !current() ||
      state.capabilities !== useUIStore.getState().capabilities
    )
      return
    useToastStore.getState().show('侧栏布局未保存，当前工作仍保留', 'error', {
      action: {
        label: '重试',
        run: () => {
          if (current())
            useUIStore.getState().setCapabilityLayout({ ...useUIStore.getState().capabilities })
        },
      },
    })
  })
})
