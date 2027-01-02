import { useCapabilities } from '../../custom-capability/capability-projection'
import { promotionPanel, promotionStages } from '../../promotion/promotion-stages'
import { refreshProjectTree } from '../../workspace-open/project-tools'
import { toggleBrowserPanel } from '../../browser/toggle-browser-panel'
import { workspaceRefLabel } from '@shared/workspace-ref'
import { APP_EDITION_LABEL } from '../../../app-metadata'
import { useToastStore } from '../../../components/common/Toast'
import { useAgentStore } from '../../../stores/agent-store'
import { useBrowserStore } from '../../../stores/browser-store'
import type { Command } from '../../../stores/command-store'
import { useCommandStore } from '../../../stores/command-store'
import { useFsStore } from '../../../stores/fs-store'
import { useGitBackupStore } from '../../../stores/git-backup-store'
import { useGitStore } from '../../../stores/git-store'
import { useTabStore } from '../../../stores/tab-store'
import { UI_DEFAULTS, useUIStore } from '../../../stores/ui-store'
import { useAppPageStore } from '../../../stores/app-page-store'
import { useUpdateStore } from '../../../stores/update-store'
import { activatePromotion } from '../../promotion/promotion-navigation'
import { isStandardProject, useWorkspaceStore } from '../../../stores/workspace-store'
import type { ActivityPanel } from '../../../types'
import { newTerminal } from '../../../bootstrap/commands/terminal-navigation'
import { createScheduledTaskTab } from '../../scheduled-tasks/scheduled-task-view-model'
import { enterCompanyWorkspace } from '../../company-workspace/company-workspace-commands'
import { openDefaultBrowserTab } from '../../web-resources/open-default-browser-tab'
import type { CommandContext, ContextTarget } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

type ActivityTarget = Extract<ContextTarget, { kind: 'activity' }>
type SidebarTarget = Extract<ContextTarget, { kind: 'sidebar' }>
type StatusTarget = Extract<ContextTarget, { kind: 'status-item' }>
type LayoutTarget = Extract<ContextTarget, { kind: 'layout' }>

function resetSidebarWidth() {
  const standard =
    useAppPageStore.getState().page === 'workbench' &&
    isStandardProject(useWorkspaceStore.getState())
  useUIStore.getState().setSidebarWidth(standard ? 400 : UI_DEFAULTS.sidebarWidth)
}

const ACTIVITY_LABELS: Record<string, string> = {
  'workspace-home': '项目首页',
  'company-dashboards': '固定看板',
  'company-workspace': '公司经营',
  'company-accounts': '公司账目',
  cclink: 'CCLink 远程',
  sessions: '会话',
  files: '文件',
  browser: '浏览器',
  'data-sources': '数据源',
  terminal: '终端',
  operations: '网站与账号',
  'video-creation': '视频创作',
  production: '硬件生产',
  'scheduled-tasks': '定时任务',
  'short-work': '写作',
  writing: '写作',
  'circuit-design': '电路设计',
  'product-shape': '结构设计',
  handoffs: '交办',
  ...Object.fromEntries(promotionStages.map((s) => [s.panelId, s.name])),
  'project-bot': '项目 Bot',
  settings: '设置',
}

function activityTarget(context?: CommandContext): ActivityTarget | null {
  return context?.target?.kind === 'activity' ? context.target : null
}

function sidebarTarget(context?: CommandContext): SidebarTarget | null {
  return context?.target?.kind === 'sidebar' ? context.target : null
}

function statusTarget(context?: CommandContext): StatusTarget | null {
  return context?.target?.kind === 'status-item' ? context.target : null
}

function layoutTarget(context?: CommandContext): LayoutTarget | null {
  return context?.target?.kind === 'layout' ? context.target : null
}

async function capabilityAction(
  context: CommandContext | undefined,
  action: 'rename' | 'remove' | 'snapshots' | 'home' | 'settings' | 'temporary',
) {
  const target = activityTarget(context)
  const { showDialog, chooseHome, homeNavigation } =
    await import('../../custom-capability/custom-capability-store')
  if (
    !target?.activityId.startsWith('custom-html:') ||
    target.capability?.generation !== useWorkspaceStore.getState().generation
  )
    throw Error('工作空间已切换')
  const id = target.activityId.slice('custom-html:'.length)
  if (action === 'temporary') return useCapabilities.setState({ temporaryDefault: true })
  if (action === 'settings') return homeNavigation(true)
  if (action === 'home') return chooseHome(useCapabilities.getState().homeId === id ? null : id)
  showDialog(id, action)
}

function pinActivity(context: CommandContext | undefined, pinned: boolean) {
  const target = activityTarget(context)
  if (
    !target?.capability ||
    target.capability.generation !== useWorkspaceStore.getState().generation
  )
    throw Error('工作空间已切换')
  useUIStore.getState().pinCapability(target.activityId, pinned)
}

function activityPanel(id: string): ActivityPanel | null {
  return Object.hasOwn(ACTIVITY_LABELS, id) && id !== 'settings' ? (id as ActivityPanel) : null
}

async function copyText(value: string, label: string): Promise<void> {
  await navigator.clipboard.writeText(value)
  useToastStore.getState().show(`${label}已复制`, 'success')
}

function getStatusValue(itemId: string): { value: string; label: string } | null {
  if (itemId === 'agent') {
    return { value: useAgentStore.getState().backendState, label: 'Agent 状态' }
  }
  if (itemId === 'workspace-switch') {
    const path = useFsStore.getState().switchingPath
    return path ? { value: `正在切换到 ${path}`, label: '项目切换状态' } : null
  }
  if (itemId === 'active-tab') {
    const tab = useTabStore.getState().getActiveTab()
    return tab ? { value: `${tab.title} (${tab.type})`, label: 'Tab 状态' } : null
  }
  if (itemId === 'workspace') {
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    return { value: ref.kind === 'global' ? workspaceRefLabel(ref) : ref.path, label: '工作区信息' }
  }
  if (itemId === 'browser-url') {
    const tab = useTabStore.getState().getActiveTab()
    const url = tab ? useBrowserStore.getState().tabs[tab.id]?.url : null
    return url ? { value: url, label: '浏览器 URL' } : null
  }
  if (itemId === 'git-backup') {
    const state = useGitBackupStore.getState()
    const value = state.error
      ? `失败: ${state.error}`
      : state.projectStatus?.lastBackupAt
        ? `已备份: ${state.projectStatus.lastBackupAt}`
        : '尚未备份'
    return { value, label: 'Git 备份状态' }
  }
  if (itemId === 'git') {
    const snapshot = useGitStore.getState().snapshot
    if (!snapshot || snapshot.availability !== 'available') return null
    const branch = snapshot.detached
      ? `detached@${snapshot.headOid?.slice(0, 7) ?? 'HEAD'}`
      : (snapshot.branch ?? '未命名分支')
    const upstream = snapshot.upstream
      ? `${snapshot.upstream} ↑${snapshot.ahead ?? 0} ↓${snapshot.behind ?? 0}`
      : '无上游'
    return {
      value: `${branch} · ${snapshot.changeCount} 个变更 · +${snapshot.additions} -${snapshot.deletions} · ${upstream}`,
      label: 'Git 状态',
    }
  }
  if (itemId === 'update') {
    const state = useUpdateStore.getState()
    const release = state.snapshot.availableRelease
    return {
      value: release
        ? `可更新到 ${release.version}`
        : state.snapshot.phase === 'failed'
          ? `失败: ${state.snapshot.error?.userMessage ?? '未知错误'}`
          : state.snapshot.phase === 'readyToInstall'
            ? '更新已下载并校验'
            : '未发现待下载更新',
      label: '更新状态',
    }
  }
  if (itemId === 'edition') return { value: APP_EDITION_LABEL, label: '版本信息' }
  return null
}

async function createForSidebar(panelId: string): Promise<void> {
  const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
  if (panelId === 'files') {
    const workspacePath = useFsStore.getState().workspacePath
    if (workspaceRef.kind !== 'local' || workspacePath !== workspaceRef.path)
      throw new Error('请在当前项目文件树中创建文件')
    useFsStore.getState().startEditing('new-file', workspacePath)
    return
  }
  if (panelId === 'browser') {
    await openDefaultBrowserTab(workspaceRef)
    return
  }
  if (panelId === 'terminal') return newTerminal()
  if (panelId === 'scheduled-tasks') {
    const workspacePath = useFsStore.getState().workspacePath
    if (!workspacePath || workspaceRef.kind !== 'local') throw new Error('当前没有本地工作区')
    useTabStore.getState().openTab(createScheduledTaskTab(workspacePath))
    return
  }
  throw new Error('当前侧栏没有可创建对象')
}

export function createShellContextCommands(): Command[] {
  return [
    {
      id: 'activity.open',
      label: '打开面板',
      visible: (context) =>
        activityTarget(context)?.capability?.panel ??
        !activityTarget(context)?.activityId.startsWith('custom:'),
      contextOnly: true,
      category: '工作台',
      contextLabel: (context) => {
        const id = activityTarget(context)?.activityId
        return `打开${id ? (ACTIVITY_LABELS[id] ?? id) : ''}`
      },
      checked: (context) => {
        const panel = activityPanel(activityTarget(context)?.activityId ?? '')
        const ui = useUIStore.getState()
        return Boolean(panel && panel === ui.activePanel && ui.sidebarVisible)
      },
      action: (context) => {
        const id = activityTarget(context)?.activityId
        if (!id) throw new Error('活动入口已失效')
        if (id === 'workspace-home')
          return useCommandStore
            .getState()
            .executeCommand('workspace.home', { source: 'context-menu' })
        if (id === 'settings') {
          useTabStore.getState().openTab({ type: 'settings', title: '设置', icon: '⚙️' })
          useUIStore.getState().hideSidebar()
          return
        }
        const panel = activityPanel(id)
        if (!panel) throw new Error('活动入口不可用')
        if (panel === 'company-workspace' || panel === 'company-accounts') {
          return enterCompanyWorkspace(panel === 'company-accounts' ? 'finance' : 'overview')
        }
        const ui = useUIStore.getState()
        if (panel === 'browser') return toggleBrowserPanel()
        const promotion = promotionPanel(panel)
        if (promotion) {
          const ref = useWorkspaceStore.getState().activeWorkspaceRef
          if (ref.kind !== 'global') return activatePromotion(ref, promotion.id)
        }
        if (ui.activePanel !== panel || !ui.sidebarVisible) ui.setActivePanel(panel)
      },
    },
    {
      id: 'activity.capabilityHome',
      label: '设为项目首页',
      contextOnly: true,
      category: '工作台',
      contextLabel: (context) =>
        activityTarget(context)?.activityId === 'custom-html:' + useCapabilities.getState().homeId
          ? '恢复默认首页'
          : '设为项目首页',
      visible: (context) =>
        useCapabilities.getState().homeId !== undefined &&
        !!activityTarget(context)?.activityId.startsWith('custom-html:'),
      action: (context) => capabilityAction(context, 'home'),
    },
    {
      id: 'activity.defaultHome',
      label: '查看默认首页',
      contextOnly: true,
      category: '工作台',
      visible: (context) => activityTarget(context)?.capability?.surface === 'home',
      action: (context) => capabilityAction(context, 'temporary'),
    },
    {
      id: 'activity.homeSettings',
      label: '项目首页设置',
      contextOnly: true,
      category: '工作台',
      visible: (context) => activityTarget(context)?.capability?.surface === 'home',
      action: (context) => capabilityAction(context, 'settings'),
    },
    {
      id: 'activity.renameCapability',
      label: '重命名能力',
      contextOnly: true,
      category: '工作台',
      visible: (context) =>
        useWorkspaceStore.getState().activeWorkspaceRef.kind !== 'global' &&
        activityTarget(context)?.capability?.surface !== 'home' &&
        !!activityTarget(context)?.activityId.startsWith('custom-html:'),
      action: (context) => capabilityAction(context, 'rename'),
    },
    {
      id: 'activity.restoreCapability',
      label: '查看快照与恢复',
      contextOnly: true,
      category: '工作台',
      visible: (context) =>
        useWorkspaceStore.getState().activeWorkspaceRef.kind !== 'global' &&
        activityTarget(context)?.capability?.surface !== 'home' &&
        !!activityTarget(context)?.activityId.startsWith('custom-html:'),
      action: (context) => capabilityAction(context, 'snapshots'),
    },
    {
      id: 'activity.removeCapability',
      label: '删除能力',
      contextOnly: true,
      category: '工作台',
      visible: (context) =>
        useWorkspaceStore.getState().activeWorkspaceRef.kind !== 'global' &&
        activityTarget(context)?.capability?.surface !== 'home' &&
        !!activityTarget(context)?.activityId.startsWith('custom-html:'),
      action: (context) => capabilityAction(context, 'remove'),
    },
    {
      id: 'activity.hideWorkMode',
      label: '移出常用',
      contextOnly: true,
      category: '工作台',
      visible: (context) =>
        !['page', 'home'].includes(activityTarget(context)?.capability?.surface ?? '') &&
        activityTarget(context)?.capability?.pinned === true,
      action: (context) => pinActivity(context, false),
    },
    {
      id: 'activity.showWorkMode',
      label: '固定到常用',
      contextOnly: true,
      category: '工作台',
      visible: (context) =>
        !['page', 'home'].includes(activityTarget(context)?.capability?.surface ?? '') &&
        activityTarget(context)?.capability?.pinned === false,
      action: (context) => pinActivity(context, true),
    },
    {
      id: 'sidebar.createCurrent',
      label: '新建',
      contextOnly: true,
      category: '侧栏',
      contextLabel: (context) => {
        const panel = sidebarTarget(context)?.panelId
        if (panel === 'files') return '新建文件'
        if (panel === 'browser') return '新建浏览器页'
        if (panel === 'terminal') return '新建 Terminal'
        if (panel === 'scheduled-tasks') return '新建定时任务'
        return '新建'
      },
      visible: (context) =>
        ['files', 'browser', 'terminal', 'scheduled-tasks'].includes(
          sidebarTarget(context)?.panelId ?? '',
        ),
      action: (context) => createForSidebar(sidebarTarget(context)?.panelId ?? ''),
    },
    {
      id: 'sidebar.refresh',
      label: '刷新文件树',
      contextOnly: true,
      category: '侧栏',
      visible: (context) => sidebarTarget(context)?.panelId === 'files',
      enabled: () => ({
        enabled: useWorkspaceStore.getState().activeWorkspaceRef.kind !== 'global',
        reason: '请先打开项目',
      }),
      action: () => refreshProjectTree(useWorkspaceStore.getState().activeWorkspaceRef),
    },
    {
      id: 'sidebar.hide',
      label: '隐藏侧栏',
      contextOnly: true,
      category: '布局',
      action: () => useUIStore.getState().hideSidebar(),
    },
    {
      id: 'sidebar.resetWidth',
      label: '重置侧栏宽度',
      contextOnly: true,
      category: '布局',
      action: resetSidebarWidth,
    },
    {
      id: 'status.copyValue',
      label: '复制状态',
      contextOnly: true,
      category: '状态栏',
      enabled: (context) => ({
        enabled: Boolean(getStatusValue(statusTarget(context)?.itemId ?? '')),
        reason: '当前状态已失效',
      }),
      contextLabel: (context) => {
        const status = getStatusValue(statusTarget(context)?.itemId ?? '')
        return status ? `复制${status.label}` : '复制状态'
      },
      action: (context) => {
        const status = getStatusValue(statusTarget(context)?.itemId ?? '')
        if (!status) throw new Error('当前状态已失效')
        return copyText(status.value, status.label)
      },
    },
    {
      id: 'layout.hideRegion',
      label: '隐藏区域',
      contextOnly: true,
      category: '布局',
      contextLabel: (context) =>
        layoutTarget(context)?.area === 'agent' ? '隐藏 Agent 面板' : '隐藏侧栏',
      action: (context) => {
        const area = layoutTarget(context)?.area
        if (area === 'sidebar') useUIStore.getState().hideSidebar()
        else if (area === 'agent') useUIStore.getState().setAgentPanelMode('hidden', 'user')
        else throw new Error('布局目标已失效')
      },
    },
    {
      id: 'layout.resetSize',
      label: '重置区域宽度',
      contextOnly: true,
      category: '布局',
      contextLabel: (context) =>
        layoutTarget(context)?.area === 'agent' ? '重置 Agent 面板宽度' : '重置侧栏宽度',
      action: (context) => {
        const area = layoutTarget(context)?.area
        if (area === 'sidebar') resetSidebarWidth()
        else if (area === 'agent') useUIStore.getState().setAgentPanelWidth(350)
        else throw new Error('布局目标已失效')
      },
    },
  ]
}

export const shellMenuContributions: MenuContribution[] = [
  {
    id: 'activity.open',
    targetKinds: ['activity'],
    group: '10-open',
    order: 10,
    commandId: 'activity.open',
    icon: '↗',
  },
  {
    id: 'activity.defaultHome',
    targetKinds: ['activity'],
    group: '50-custom',
    order: 0,
    commandId: 'activity.defaultHome',
  },
  {
    id: 'activity.homeSettings',
    targetKinds: ['activity'],
    group: '50-custom',
    order: 1,
    commandId: 'activity.homeSettings',
  },
  {
    id: 'activity.capabilityHome',
    targetKinds: ['activity'],
    group: '50-custom',
    order: 2,
    commandId: 'activity.capabilityHome',
  },
  {
    id: 'activity.renameCapability',
    targetKinds: ['activity'],
    group: '50-custom',
    order: 10,
    commandId: 'activity.renameCapability',
  },
  {
    id: 'activity.restoreCapability',
    targetKinds: ['activity'],
    group: '50-custom',
    order: 20,
    commandId: 'activity.restoreCapability',
  },
  {
    id: 'activity.removeCapability',
    targetKinds: ['activity'],
    group: '50-custom',
    order: 30,
    commandId: 'activity.removeCapability',
  },
  {
    id: 'activity.hideWorkMode',
    targetKinds: ['activity'],
    group: '70-arrange',
    order: 10,
    commandId: 'activity.hideWorkMode',
    icon: '⇣',
  },
  {
    id: 'activity.showWorkMode',
    targetKinds: ['activity'],
    group: '70-arrange',
    order: 20,
    commandId: 'activity.showWorkMode',
    icon: '⇡',
  },
  {
    id: 'activity.sidebar',
    targetKinds: ['activity'],
    group: '80-layout',
    order: 10,
    commandId: 'workbench.toggleSidebar',
    when: (context) =>
      !['page', 'home'].includes(activityTarget(context)?.capability?.surface ?? '') &&
      activityTarget(context)?.activityId !== 'settings',
    icon: '▤',
  },
  {
    id: 'sidebar.create',
    targetKinds: ['sidebar'],
    group: '10-create',
    order: 10,
    commandId: 'sidebar.createCurrent',
    icon: '+',
  },
  {
    id: 'sidebar.refresh',
    targetKinds: ['sidebar'],
    group: '20-refresh',
    order: 10,
    commandId: 'sidebar.refresh',
    icon: '↻',
  },
  {
    id: 'sidebar.reset-width',
    targetKinds: ['sidebar'],
    group: '80-layout',
    order: 10,
    commandId: 'sidebar.resetWidth',
    icon: '↔',
  },
  {
    id: 'sidebar.hide',
    targetKinds: ['sidebar'],
    group: '80-layout',
    order: 20,
    commandId: 'sidebar.hide',
    icon: '−',
  },
  {
    id: 'status.copy',
    targetKinds: ['status-item'],
    group: '40-copy',
    order: 10,
    commandId: 'status.copyValue',
    icon: '📋',
  },
  {
    id: 'status.diagnostics',
    targetKinds: ['status-item'],
    group: '80-diagnostics',
    order: 10,
    commandId: 'diagnostics.copyWorkspaceState',
    icon: 'ⓘ',
    when: (context) =>
      ['agent', 'workspace', 'workspace-switch'].includes(statusTarget(context)?.itemId ?? ''),
  },
  {
    id: 'layout.reset-size',
    targetKinds: ['layout'],
    group: '80-layout',
    order: 10,
    commandId: 'layout.resetSize',
    icon: '↔',
  },
  {
    id: 'layout.hide',
    targetKinds: ['layout'],
    group: '80-layout',
    order: 20,
    commandId: 'layout.hideRegion',
    icon: '−',
  },
]
