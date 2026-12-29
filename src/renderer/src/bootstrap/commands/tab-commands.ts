import { supportsLocalCapture } from '../../features/remote-desktop/desktop-mode'
import { openLocalDesktop } from '../../features/remote-desktop/open-local-desktop'
import {
  pickAndOpenLocalFiles,
  pickAndBrowseLocalFolder,
} from '../../features/local-browse/open-local-path'
import { currentHostId } from '../../features/hosts/navigation'
import { isHostsWorkspace } from '../../features/workspace-open/fixed-spaces-store'
import { hostDesktopTarget, openHostDesktop } from '../../features/remote-desktop/open-host-desktop'
import { useCommandStore } from '../../stores/command-store'
import {
  cycleTab,
  focusRecentTerminal,
  newTerminal,
  terminalAvailability,
} from './terminal-navigation'
import { isMacPlatform, macShortcut } from '@shared/keybindings'
import type { Command } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openDefaultBrowserTab } from '../../features/web-resources/open-default-browser-tab'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { moveBrowserTabToNewWindow } from '../../utils/move-browser-tab-to-window'
import {
  hasRecentlyClosedTabs,
  reopenLastClosedTabs,
} from '../../features/tab-recovery/tab-recovery'

export function createTabCommands(standard = false, terminalFirst = false): Command[] {
  const mac = isMacPlatform(typeof navigator === 'undefined' ? '' : navigator.platform)
  return [
    {
      id: 'workbench.newTab',
      label: terminalFirst
        ? '新建标签（网页里新建网页，其他新建终端）'
        : '新建标签（网页里新建网页，其他新建 Markdown）',
      category: 'Tab',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyT', modifiers: ['primary'] }],
      },
      enabled: () =>
        useTabStore.getState().getActiveTab()?.type !== 'browser' && terminalFirst
          ? terminalAvailability()
          : true,
      action: async (context) => {
        const web = useTabStore.getState().getActiveTab()?.type === 'browser'
        const commandId = web
          ? 'browser.newTab'
          : terminalFirst
            ? 'terminal.newTab'
            : 'editor.newMarkdown'
        const result = await useCommandStore
          .getState()
          .executeCommand(commandId, context ?? { source: 'toolbar' })
        if (!result.ok) throw new Error(result.message)
      },
    },
    {
      id: 'file.openLocal',
      label: '打开文件…',
      category: '本机',
      ...macShortcut('global', { code: 'KeyO', modifiers: ['primary'] }),
      action: pickAndOpenLocalFiles,
    },
    {
      id: 'folder.browseLocal',
      label: '打开文件夹…',
      category: '本机',
      ...macShortcut('global', { code: 'KeyO', modifiers: ['primary', 'shift'] }),
      action: pickAndBrowseLocalFolder,
    },
    {
      id: 'editor.newMarkdown',
      ...macShortcut('global'),
      label: '新建 Markdown 草稿',
      category: 'Tab',
      action: () =>
        useTabStore
          .getState()
          .openTab({ type: 'editor', title: '未命名.md', icon: '📄', forceNew: true }),
    },
    {
      id: 'browser.newTab',
      ...macShortcut('global'),
      label: '新建浏览器页',
      category: '浏览器',
      action: async () => {
        const result = await openDefaultBrowserTab(useWorkspaceStore.getState().activeWorkspaceRef)
        useTabStore.getState().requestAddressFocus(result.tabId)
        return result
      },
    },
    {
      id: 'desktop.newTab',
      label: '新建桌面标签',
      category: 'Tab',
      action: () => {
        const ref = useWorkspaceStore.getState().activeWorkspaceRef
        const id = currentHostId()
        if (id !== undefined || isHostsWorkspace(ref)) {
          const target = id && hostDesktopTarget(id, ref)
          if (!target)
            throw Error('当前主机或设备不支持远程桌面，请选择 SSH、CodexHost 或 CCLink 主机。')
          return openHostDesktop(target)
        }
        if (supportsLocalCapture({ workspaceRef: ref, tabScope: useTabStore.getState().tabScope }))
          return openLocalDesktop()
        return useTabStore
          .getState()
          .openTab({ type: 'remote-desktop', title: '远程桌面', icon: '🖥', forceNew: true })
      },
    },
    {
      id: 'terminal.newTab',
      label: '新建终端 Terminal',
      category: 'Terminal',
      ...macShortcut('global', { code: 'Backquote', modifiers: ['control', 'shift'] }),
      enabled: terminalAvailability,
      action: () => newTerminal(),
    },
    ...(mac
      ? [
          {
            id: 'terminal.focusRecent',
            label: '切换最近终端',
            category: 'Terminal',
            ...macShortcut('global', { code: 'Backquote', modifiers: ['control'] }),
            enabled: () =>
              useTabStore.getState().getActiveTab()?.type === 'terminal' || terminalAvailability(),
            action: focusRecentTerminal,
          },
        ]
      : []),
    {
      id: 'workbench.closeTab',
      label: '关闭当前 Tab',
      category: 'Tab',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyW', modifiers: ['primary'] }],
      },
      contextLabel: (context) => {
        const tabId = context.target?.kind === 'tab' ? context.target.tabId : null
        const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
        return tab?.type === 'terminal' || tab?.type === 'terminal-record'
          ? '关闭 Terminal'
          : context.target?.kind === 'tab'
            ? '关闭'
            : '关闭当前 Tab'
      },
      enabled: (context) => {
        const { activeTabId, tabs } = useTabStore.getState()
        const tabId = context.target?.kind === 'tab' ? context.target.tabId : activeTabId
        const tab = tabs.find((item) => item.id === tabId)
        return {
          enabled: Boolean(tab && tab.type !== 'workspace-home'),
          reason: tab?.type === 'workspace-home' ? '项目首页始终固定' : '标签页已关闭',
        }
      },
      action: (context) => {
        const { activeTabId } = useTabStore.getState()
        const tabId = context?.target?.kind === 'tab' ? context.target.tabId : activeTabId
        if (tabId) return closeTabWithDraftPolicy(tabId)
      },
    },
    {
      id: 'workbench.reopenClosedTab',
      label: '重新打开已关闭的 Tab',
      category: 'Tab',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyT', modifiers: ['primary', 'shift'] }],
      },
      enabled: () => {
        const enabled = hasRecentlyClosedTabs()
        return { enabled, reason: enabled ? undefined : '当前项目没有可恢复的已关闭 Tab' }
      },
      action: async () => {
        const result = await reopenLastClosedTabs()
        if (result.restored === 0 && result.missing === 0) {
          throw new Error('当前项目没有可恢复的已关闭 Tab')
        }
      },
    },
    {
      id: 'workbench.moveTabToNewWindow',
      ...macShortcut('browser'),
      label: '移至新窗口',
      category: 'Tab',
      enabled: (context) => {
        const state = useTabStore.getState()
        const tabId = context.target?.kind === 'tab' ? context.target.tabId : state.activeTabId
        const tab = state.tabs.find((item) => item.id === tabId)
        const placement = tabId ? useWorkbenchWindowStore.getState().placements[tabId] : undefined
        return {
          enabled: Boolean(tab?.type === 'browser' && !isDetachedFromMain(placement)),
          reason: tab?.type === 'browser' ? '标签页已在独立窗口' : '当前仅支持 Browser Tab',
        }
      },
      action: async (context) => {
        const tabStore = useTabStore.getState()
        const tabId = context?.target?.kind === 'tab' ? context.target.tabId : tabStore.activeTabId
        if (!tabId) throw new Error('标签页已关闭')
        await moveBrowserTabToNewWindow(tabId)
      },
    },
    {
      id: 'tab.nextTab',
      label: '下一个 Tab',
      category: 'Tab',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings:
          mac && standard
            ? [
                { code: 'Tab', modifiers: ['control'] },
                { code: 'BracketRight', modifiers: ['primary', 'shift'] },
              ]
            : mac
              ? [{ code: 'BracketRight', modifiers: ['primary', 'alt'] }]
              : [{ code: 'Tab', modifiers: ['primary'] }],
      },
      action: () => cycleTab(1),
    },
    {
      id: 'tab.prevTab',
      label: '上一个 Tab',
      category: 'Tab',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings:
          mac && standard
            ? [
                { code: 'Tab', modifiers: ['control', 'shift'] },
                { code: 'BracketLeft', modifiers: ['primary', 'shift'] },
              ]
            : mac
              ? [{ code: 'BracketLeft', modifiers: ['primary', 'alt'] }]
              : [{ code: 'Tab', modifiers: ['primary', 'shift'] }],
      },
      action: () => cycleTab(-1),
    },
  ]
}
