import { captureProjectOpening } from '../../../stores/open-projects-store'
import { closeProjectView } from '../../workspace-open/close-project'
import { openResearchBoard } from '../../project-hub/navigation'
import { openHostsWorkbench } from '../../hosts/navigation'
import {
  openMemoryWorkbench,
  openSettingsWorkbench,
} from '../../../components/settings/settings-workspace-navigation'
import { findFixedSpaceRoleByPath, isFixedSpacePath } from '@shared/fixed-spaces'
import { requestWorkCleanup, localConversations } from '../../running-work/work-cleanup'
import { workspaceRefKey } from '@shared/workspace-ref'
import { inspectWorkspaceWork } from '../../running-work/workspace-work'
import { askProjectClose } from '../../running-work/ProjectCloseDialog'
import { useAgentStore } from '../../../stores/agent-store'
import { getRunningProjectCounts } from '../../agent-conversations/project-activity'
import { showWorkspaceHome } from '../../workspace-open/workspace-home-navigation'
import { openWorkspaceRef } from '../../workspace-open/workspace-open-controller'
import { useWorkspaceOpenStore } from '../../workspace-open/workspace-open-store'
import {
  useFixedSpacesStore,
  openBoundCompany,
  openCompanySpaceHome,
  openFixedSpace,
  openPersonalSpace,
} from '../../workspace-open/fixed-spaces-store'
import { renameLocalProject, renameRemoteProject } from '../../workspace-open/project-name'
import type { Command } from '../../../stores/command-store'
import { useFsStore } from '../../../stores/fs-store'
import { useOpenProjectsStore } from '../../../stores/open-projects-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useToastStore } from '../../../components/common/Toast'
import type { CommandContext } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'
import {
  playingTabs,
  setTabsMuted,
  useBrowserAudioStore,
} from '../../browser-audio/browser-audio-store'

function projectPath(context?: CommandContext): string | null {
  return context?.target?.kind === 'project' ? context.target.path : null
}

function projectNameFromContext(context?: CommandContext): string {
  const target = context?.target
  if (target?.kind !== 'project' && target?.kind !== 'remote-workspace') return ''
  if (target.name) return target.name
  return target.kind === 'project' ? (target.path.split('/').filter(Boolean).pop() ?? '') : ''
}

function pinnableWorkspaceKey(context?: CommandContext): string | null {
  const target = context?.target
  if (target?.kind === 'remote-workspace' || target?.kind === 'project') return target.workspaceKey
  return null
}

function projectAudio(context?: CommandContext) {
  const key = pinnableWorkspaceKey(context)
  const tabs = playingTabs(useBrowserAudioStore.getState().tabs).filter(
    (tab) => tab.workspaceKey === key,
  )
  return { tabs, mute: tabs.some((tab) => !tab.muted) }
}

function isFixedProject(path: string | null): boolean {
  const spaces = useFixedSpacesStore.getState().spaces
  return !!path && isFixedSpacePath(spaces, path)
}

async function activateProjectForMenu(
  path: string,
  intent: 'home' | 'workspace-settings',
): Promise<boolean> {
  const role = findFixedSpaceRoleByPath(useFixedSpacesStore.getState().spaces, path)
  switch (role) {
    case 'personal':
      return intent === 'home'
        ? !!(await openPersonalSpace())
        : !!(await openFixedSpace('personal'))
    case 'company':
      return intent === 'home' ? openCompanySpaceHome() : openBoundCompany('overview')
    case 'hub':
      return openResearchBoard()
    case 'memory':
      return openMemoryWorkbench()
    case 'hosts':
      return openHostsWorkbench()
  }
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind === 'local' && active.path === path) return true
  if (role === 'settings') return openSettingsWorkbench()
  const success = await useFsStore.getState().openRecentWorkspace(path)
  if (!success) {
    const inspect = window.cclinkStudio?.workspaceState?.inspectWorkspaceEntry
    const missing = inspect ? (await inspect(path).catch(() => undefined)) === null : false
    if (missing) {
      useWorkspaceOpenStore.getState().showRecovery(path)
      return false
    }
    const reason = useFsStore.getState().error
    useToastStore.getState().show(reason || '项目切换失败，已保留当前现场', 'error')
  }
  return success
}

async function copyProjectPath(path: string): Promise<void> {
  await navigator.clipboard.writeText(path)
  useToastStore.getState().show('项目路径已复制', 'success')
}

export function createProjectContextCommands(): Command[] {
  return [
    {
      id: 'project.activate',
      label: '切换到项目',
      contextOnly: true,
      category: '项目',
      checked: (context) => {
        const path = projectPath(context)
        const active = useWorkspaceStore.getState().activeWorkspaceRef
        return Boolean(path && active.kind === 'local' && active.path === path)
      },
      enabled: (context) => {
        const path = projectPath(context)
        return {
          enabled:
            isFixedProject(path) ||
            Boolean(path && useOpenProjectsStore.getState().openProjectPaths.includes(path)),
          reason: '项目已关闭',
        }
      },
      action: async (context) => {
        const path = projectPath(context)
        if (!path) throw new Error('项目目标已失效')
        await activateProjectForMenu(path, 'home')
      },
    },
    {
      id: 'workspace.togglePinned',
      label: '固定项目',
      contextOnly: true,
      category: '项目',
      visible: (context) => !isFixedProject(pinnableWorkspaceKey(context)),
      contextLabel: (context) =>
        useOpenProjectsStore
          .getState()
          .pinnedWorkspaceKeys.includes(pinnableWorkspaceKey(context) ?? '')
          ? '解除固定'
          : '固定项目',
      enabled: (context) => {
        const key = pinnableWorkspaceKey(context)
        const state = useOpenProjectsStore.getState()
        return Boolean(
          key &&
          (state.openProjectPaths.includes(key) ||
            state.openRemoteWorkspaceRefs.some((ref) => workspaceRefKey(ref) === key)),
        )
      },
      action: (context) => {
        const key = pinnableWorkspaceKey(context)
        if (key && !isFixedProject(key)) useOpenProjectsStore.getState().toggleWorkspacePinned(key)
      },
    },
    {
      id: 'project.rename',
      label: '重命名',
      contextOnly: true,
      category: '项目',
      // Fixed spaces keep their product names.
      visible: (context) => !isFixedProject(pinnableWorkspaceKey(context)),
      action: async (context) => {
        const target = context?.target
        const name = context?.inputValue ?? ''
        if (target?.kind === 'remote-workspace') renameRemoteProject(target.workspaceKey, name)
        else if (target?.kind === 'project' && !isFixedProject(target.path))
          await renameLocalProject(target.path, name)
        else throw Error('项目目标已失效')
      },
    },
    {
      id: 'project.settings',
      label: '项目设置',
      contextLabel: (context) =>
        context.target?.kind === 'remote-workspace' ? '项目配置' : '项目设置',
      // Fixed system spaces (hub, hosts, settings) do not use ordinary project settings.
      visible: (context) => {
        const path = projectPath(context)
        if (!path) return true
        const role = findFixedSpaceRoleByPath(useFixedSpacesStore.getState().spaces, path)
        return role !== 'hosts' && role !== 'settings' && role !== 'memory' && role !== 'hub'
      },
      contextOnly: true,
      category: '项目',
      action: async (context) => {
        const target = context?.target
        if (target?.kind === 'remote-workspace') {
          const ref = useOpenProjectsStore
            .getState()
            .openRemoteWorkspaceRefs.find(
              (candidate) => workspaceRefKey(candidate) === target.workspaceKey,
            )
          if (!ref) throw Error('远程项目已关闭')
          const active = useWorkspaceStore.getState().activeWorkspaceRef
          const current =
            workspaceRefKey(active) === target.workspaceKey ? active : await openWorkspaceRef(ref)
          showWorkspaceHome(current, 'user', 'workspace')
          return
        }
        const path = projectPath(context)
        if (!path) throw Error('项目目标已失效')
        if (await activateProjectForMenu(path, 'workspace-settings'))
          showWorkspaceHome({ kind: 'local', path }, 'user', 'workspace')
      },
    },
    {
      id: 'project.toggleMuted',
      label: '静音此项目的网页',
      contextOnly: true,
      category: '项目',
      visible: (context) => projectAudio(context).tabs.length > 0,
      contextLabel: (context) =>
        projectAudio(context).mute ? '静音此项目的网页' : '取消静音此项目的网页',
      action: async (context) => {
        const { tabs, mute } = projectAudio(context)
        await setTabsMuted(tabs, mute)
      },
    },
    {
      id: 'project.copyPath',
      label: '复制项目路径',
      contextOnly: true,
      category: '项目',
      action: (context) => {
        const path = projectPath(context)
        if (!path) throw new Error('项目目标已失效')
        return copyProjectPath(path)
      },
    },
    {
      id: 'project.revealInFileManager',
      label: '在 Finder 中显示',
      contextOnly: true,
      category: '项目',
      action: async (context) => {
        const path = projectPath(context)
        if (!path) throw new Error('项目目标已失效')
        await window.cclinkStudio.fs.revealPath({ workspacePath: path, targetPath: path })
      },
    },
    {
      id: 'project.close',
      label: '关闭项目',
      contextOnly: true,
      category: '项目',
      enabled: (context) => {
        const path = projectPath(context)
        const isFixed = isFixedProject(path)
        return {
          enabled: Boolean(
            path && !isFixed && useOpenProjectsStore.getState().openProjectPaths.includes(path),
          ),
          reason: isFixed ? '固定入口不能关闭' : '项目已关闭',
        }
      },
      action: async (context) => {
        const path = projectPath(context)
        if (!path) throw new Error('项目目标已失效')
        if (isFixedProject(path)) throw new Error('固定入口不能关闭')
        const stillOpen = captureProjectOpening(path)
        const running =
          getRunningProjectCounts(useAgentStore.getState().conversations).get(path) ?? 0
        const work = await inspectWorkspaceWork(path)
        if (!stillOpen()) return
        if (
          running ||
          localConversations(path).length ||
          work.tasks.length ||
          work.affairs.length ||
          work.terminals.length ||
          work.errors.length
        ) {
          const name = projectNameFromContext(context)
          const choice = await askProjectClose(name, running, work)
          if (!choice || !stillOpen() || isFixedProject(path)) return
          if (choice !== 'view' && !(await requestWorkCleanup(path, choice === 'disable-tasks')))
            return
          if (
            isFixedProject(path) ||
            !useOpenProjectsStore.getState().openProjectPaths.includes(path)
          )
            return
        }
        if (stillOpen()) await closeProjectView({ kind: 'local', path })
      },
    },
  ]
}

export const projectMenuContributions: MenuContribution[] = [
  {
    id: 'project.settings',
    targetKinds: ['project', 'remote-workspace'],
    group: '10-open',
    order: 20,
    commandId: 'project.settings',
    icon: '⚙',
  },
  {
    id: 'project.activate',
    targetKinds: ['project'],
    group: '10-open',
    order: 10,
    commandId: 'project.activate',
    icon: '✓',
  },
  {
    id: 'project.rename',
    targetKinds: ['project', 'remote-workspace'],
    group: '20-edit',
    order: 5,
    commandId: 'project.rename',
    icon: '✎',
    inlineInput: { ariaLabel: '项目名称', initialValue: projectNameFromContext },
  },
  {
    id: 'workspace.pin',
    targetKinds: ['project', 'remote-workspace'],
    group: '20-edit',
    order: 10,
    commandId: 'workspace.togglePinned',
    icon: '⚑',
  },
  {
    id: 'project.mute',
    targetKinds: ['project', 'remote-workspace'],
    group: '20-edit',
    order: 20,
    commandId: 'project.toggleMuted',
    icon: '♪',
  },
  {
    id: 'project.copy-path',
    targetKinds: ['project'],
    group: '40-copy',
    order: 10,
    commandId: 'project.copyPath',
    icon: '📋',
  },
  {
    id: 'project.reveal',
    targetKinds: ['project'],
    group: '40-copy',
    order: 20,
    commandId: 'project.revealInFileManager',
    icon: '↗',
  },
  {
    id: 'project.diagnostics',
    targetKinds: ['project'],
    group: '80-diagnostics',
    order: 10,
    commandId: 'diagnostics.copyWorkspaceState',
    icon: 'ⓘ',
  },
  {
    id: 'project.close',
    targetKinds: ['project'],
    group: '90-manage',
    order: 10,
    commandId: 'project.close',
    icon: '✕',
  },
]
