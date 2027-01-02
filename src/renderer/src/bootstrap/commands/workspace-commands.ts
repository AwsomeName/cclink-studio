import { macShortcut } from '@shared/keybindings'
import { leaveBlocked, useAppPageStore } from '../../stores/app-page-store'
import { useUIStore } from '../../stores/ui-store'
import type { Command } from '../../stores/command-store'
import { useWorkspaceOpenStore } from '../../features/workspace-open/workspace-open-store'
import { useFsStore } from '../../stores/fs-store'
import { createOperationsDraft } from '../../features/article-publishing/create-operations-draft'
import { createPersonalNote } from '../../features/workspace-open/WorkspaceHome'
import {
  isHostsWorkspace,
  isMemoryWorkspace,
  isSettingsWorkspace,
  openPersonalSpace,
} from '../../features/workspace-open/fixed-spaces-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  showDefaultWorkspaceHome,
  showWorkspaceHome,
} from '../../features/workspace-open/workspace-home-navigation'

function hasWorkspace() {
  return useWorkspaceStore.getState().activeWorkspaceRef.kind !== 'global'
}

// Use the strip's actual order and click path, including the topbar's unsaved-settings guard.
function cycleProject(delta: 1 | -1) {
  const projects = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.project-strip button[data-project-entry]'),
  )
  if (!projects.length) return
  const index = projects.findIndex((button) => button.getAttribute('aria-current') === 'page')
  // From a fixed space, enter the strip at its first or last project.
  const next =
    index < 0
      ? projects[delta === 1 ? 0 : projects.length - 1]
      : projects[(index + delta + projects.length) % projects.length]
  if (next !== projects[index] && !next.closest('[inert]')) next.click()
}

export function createWorkspaceCommands(): Command[] {
  return [
    ...(['production', 'scheduled-tasks'] as const).map((panel) => ({
      id: 'workspace.open-' + panel,
      label: panel === 'production' ? '打开硬件生产' : '打开定时任务',
      category: '工作空间',
      enabled: () => useWorkspaceStore.getState().activeWorkspaceRef.kind === 'local',
      action: () => {
        if (useWorkspaceStore.getState().activeWorkspaceRef.kind !== 'local') return
        useAppPageStore.getState().showWorkbench()
        useUIStore.getState().showPanel(panel)
      },
    })),
    {
      id: 'workspace.web-affair-history',
      label: '查看历史网页事务',
      category: '工作空间',
      action: () => {
        useAppPageStore.getState().showWorkbench()
        useUIStore.getState().showPanel('affairs')
      },
    },
    {
      id: 'workspace.new-note',
      label: '新建笔记',
      category: '工作空间',
      action: createPersonalNote,
    },
    {
      id: 'workspace.home',
      label: '打开项目首页',
      category: '工作空间',
      action: () => {
        const ref = useWorkspaceStore.getState().activeWorkspaceRef
        if (ref.kind === 'global') return openPersonalSpace()
        showDefaultWorkspaceHome(ref)
      },
    },
    {
      id: 'workspace.settings',
      label: '项目设置',
      category: '工作空间',
      enabled: () => {
        const ref = useWorkspaceStore.getState().activeWorkspaceRef
        return (
          ref.kind !== 'global' &&
          !isHostsWorkspace(ref) &&
          !(isSettingsWorkspace(ref) || isMemoryWorkspace(ref))
        )
      },
      action: () => {
        showWorkspaceHome(useWorkspaceStore.getState().activeWorkspaceRef, 'user', 'workspace')
      },
    },
    {
      id: 'workspace.progress',
      label: '打开项目进度',
      enabled: hasWorkspace,
      category: '工作空间',
      action: () => {
        const ref = useWorkspaceStore.getState().activeWorkspaceRef
        showWorkspaceHome(ref, 'user', 'progress')
      },
    },
    {
      id: 'workspace.create-operations-draft',
      label: '新建运营稿',
      category: '工作空间',
      action: createOperationsDraft,
    },
    {
      id: 'workspace.open-default',
      label: '打开我的空间',
      category: '工作空间',
      action: () => {
        if (leaveBlocked(() => void openPersonalSpace())) return
        return openPersonalSpace()
      },
    },
    {
      id: 'workspace.unfiled',
      label: '进入未归档',
      category: '工作空间',
      action: () => {
        if (leaveBlocked(() => void useFsStore.getState().closeWorkspace())) return
        return useFsStore.getState().closeWorkspace()
      },
    },
    {
      id: 'workspace.nextProject',
      ...macShortcut('global', { code: 'Period', modifiers: ['primary'] }),
      label: '下一个项目',
      category: '工作空间',
      action: () => cycleProject(1),
    },
    {
      id: 'workspace.prevProject',
      ...macShortcut('global', { code: 'Period', modifiers: ['primary', 'shift'] }),
      label: '上一个项目',
      category: '工作空间',
      action: () => cycleProject(-1),
    },
    {
      id: 'workspace.open',
      ...macShortcut('global'),
      label: '打开项目',
      category: '工作空间',
      action: () => useWorkspaceOpenStore.getState().show(),
    },
  ]
}
