import { isMacPlatform, macShortcut } from '@shared/keybindings'
import type { Command } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { closeTabsWithDraftPolicy } from '../../utils/close-tab'
import type { CommandContext } from '../context-actions/context-target'
import type { MenuContribution } from '../context-actions/menu-contribution-registry'
import { canLeaveLeftGroup, groupOf, type GroupSide } from './editor-groups'
import {
  canDuplicateIntoGroup,
  focusSide,
  joinGroups,
  moveTab,
  resolveCurrentGroups,
  setRatio,
  splitRight,
} from './editor-groups-store'

function targetTabId(context?: CommandContext): string | null {
  return context?.target?.kind === 'tab' ? context.target.tabId : useTabStore.getState().activeTabId
}

function targetTab(context?: CommandContext) {
  const id = targetTabId(context)
  return useTabStore.getState().tabs.find((tab) => tab.id === id)
}

function sideOf(context?: CommandContext): GroupSide | null {
  const id = targetTabId(context)
  return id ? groupOf(resolveCurrentGroups(), id) : null
}

const isSplit = (): boolean => resolveCurrentGroups().split

function moveCommand(side: GroupSide, mac: boolean): Command {
  const label = side === 'right' ? '移到右侧组' : '移到左侧组'
  return {
    id: side === 'right' ? 'workbench.moveTabToRightGroup' : 'workbench.moveTabToLeftGroup',
    label,
    category: 'Tab',
    configurable: true,
    shortcutPolicy: {
      scope: 'global',
      inputPolicy: 'allow',
      defaultBindings: [
        {
          code: side === 'right' ? 'ArrowRight' : 'ArrowLeft',
          modifiers: mac ? ['primary', 'control'] : ['primary', 'alt'],
        },
      ],
    },
    enabled: (context) => {
      const tab = targetTab(context)
      if (!tab) return { enabled: false, reason: '标签页已关闭' }
      if (sideOf(context) === side) return { enabled: false, reason: `已在${label.slice(2)}` }
      if (side === 'right' && !canLeaveLeftGroup(tab))
        return { enabled: false, reason: '项目首页和固定标签留在左侧组' }
      if (side === 'left' && !isSplit()) return { enabled: false, reason: '只有一个组' }
      return true
    },
    action: (context) => {
      const id = targetTabId(context)
      if (!id || !moveTab(id, side)) throw new Error(`无法${label}`)
    },
  }
}

export function createEditorGroupCommands(): Command[] {
  const mac = isMacPlatform(typeof navigator === 'undefined' ? '' : navigator.platform)
  return [
    {
      id: 'workbench.splitRight',
      label: '向右拆分',
      category: 'Tab',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'Backslash', modifiers: ['primary'] }],
      },
      contextLabel: (context) => {
        const tab = targetTab(context)
        return tab && !canDuplicateIntoGroup(tab) ? '向右拆分（移过去）' : '向右拆分'
      },
      enabled: (context) => {
        const tab = targetTab(context)
        if (!tab) return { enabled: false, reason: '标签页已关闭' }
        if (!canLeaveLeftGroup(tab)) return { enabled: false, reason: '项目首页和固定标签不能拆分' }
        if (sideOf(context) === 'right') return { enabled: false, reason: '最多左右两个组' }
        return true
      },
      action: (context) => {
        if (!splitRight(targetTabId(context))) throw new Error('无法向右拆分')
      },
    },
    moveCommand('right', mac),
    moveCommand('left', mac),
    ...(['left', 'right'] as const).map(
      (side, index): Command => ({
        id: side === 'left' ? 'workbench.focusLeftGroup' : 'workbench.focusRightGroup',
        label: side === 'left' ? '焦点到左侧组' : '焦点到右侧组',
        category: 'Tab',
        configurable: true,
        shortcutPolicy: {
          scope: 'global',
          inputPolicy: 'allow',
          defaultBindings: [{ code: `Digit${index + 1}`, modifiers: ['primary'] }],
        },
        enabled: () => ({ enabled: isSplit(), reason: '只有一个组' }),
        action: () => {
          focusSide(side)
        },
      }),
    ),
    {
      id: 'workbench.joinGroups',
      ...macShortcut('global'),
      label: '合并所有组',
      category: 'Tab',
      enabled: () => ({ enabled: isSplit(), reason: '只有一个组' }),
      action: async () => {
        // Close the right-hand copies of previews that are also open on the left.
        const duplicates = joinGroups()
        if (duplicates.length) await closeTabsWithDraftPolicy(duplicates)
      },
    },
    {
      id: 'workbench.evenGroupWidths',
      ...macShortcut('global'),
      label: '均分组宽度',
      category: 'Tab',
      enabled: () => ({ enabled: isSplit(), reason: '只有一个组' }),
      action: () => setRatio(0.5),
    },
  ]
}

const tabTarget = ['tab'] as MenuContribution['targetKinds']

export const editorGroupMenuContributions: MenuContribution[] = [
  {
    id: 'tab.split-right',
    targetKinds: tabTarget,
    group: '35-groups',
    order: 10,
    commandId: 'workbench.splitRight',
    icon: '◫',
    when: (context) => sideOf(context) !== 'right',
  },
  {
    id: 'tab.move-to-right-group',
    targetKinds: tabTarget,
    group: '35-groups',
    order: 20,
    commandId: 'workbench.moveTabToRightGroup',
    icon: '→',
    when: (context) => isSplit() && sideOf(context) === 'left',
  },
  {
    id: 'tab.move-to-left-group',
    targetKinds: tabTarget,
    group: '35-groups',
    order: 30,
    commandId: 'workbench.moveTabToLeftGroup',
    icon: '←',
    when: (context) => isSplit() && sideOf(context) === 'right',
  },
  {
    id: 'tab.even-group-widths',
    targetKinds: tabTarget,
    group: '35-groups',
    order: 40,
    commandId: 'workbench.evenGroupWidths',
    icon: '⇔',
    when: isSplit,
  },
  {
    id: 'tab.join-groups',
    targetKinds: tabTarget,
    group: '35-groups',
    order: 50,
    commandId: 'workbench.joinGroups',
    icon: '▭',
    when: isSplit,
  },
]
