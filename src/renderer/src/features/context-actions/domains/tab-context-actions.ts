import { useToastStore } from '../../../components/common/Toast'
import { useBrowserStore } from '../../../stores/browser-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useEditorStore } from '../../../stores/editor-store'
import { contentPresentation } from '../../../utils/content-presentation'
import { runEditorSaveGuard } from '../../editor-save-guard'
import type { Command } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useFsStore } from '../../../stores/fs-store'
import { belongsToWorkspace, useTabStore } from '../../../stores/tab-store'
import { resolveConversationTab } from '../../../utils/conversation-tab'
import { closeTabsWithDraftPolicy } from '../../../utils/close-tab'
import { openLocalFile, refreshLocalHtmlPreview } from '../../local-browse/open-local-path'
import { isHtmlFilePath } from '../../../utils/html-files'
import type { CommandContext } from '../context-target'
import {
  desktopIdentity,
  identityColorFor,
  nextIdentityColor,
  normalizeTabShortName,
} from '../../tab-identity/tab-identity'
import type { MenuContribution } from '../menu-contribution-registry'
import { setTabsMuted, useBrowserAudioStore } from '../../browser-audio/browser-audio-store'

function currentTabs() {
  const key = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
  const { tabs, tabScope } = useTabStore.getState()
  return tabs.filter((tab) => belongsToWorkspace(tab, key, tabScope))
}

function tabIdFromContext(context?: CommandContext): string | null {
  return context?.target?.kind === 'tab' ? context.target.tabId : null
}

function isTabMuted(tabId: string | null): boolean {
  return useBrowserAudioStore.getState().tabs.some((tab) => tab.tabId === tabId && tab.muted)
}

function isLocalFileBackedTab(context: CommandContext): boolean {
  const tabId = tabIdFromContext(context)
  const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
  return Boolean(tab?.filePath && tab.type !== 'remote-file' && !tab.remoteFile)
}

export async function renameWorkbenchTab(
  tabId: string,
  requestedTitle: string | null,
): Promise<boolean> {
  const title = requestedTitle?.trim()
  if (!title) return false
  const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
  if (!tab || tab.localExternal || tab.type === 'folder-browser') return false

  if (tab.filePath) {
    return useFsStore.getState().confirmRename(tab.filePath, title)
  }

  useTabStore.getState().updateTabTitle(tabId, title)
  const conversation = resolveConversationTab(tab)
  if (conversation?.kind === 'local-agent') {
    useAgentStore.getState().renameConversation(conversation.conversationId, title)
  }
  return true
}

function desktopTabFromContext(context?: CommandContext) {
  const tabId = tabIdFromContext(context)
  const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
  return tab?.type === 'remote-desktop' ? tab : null
}

function currentDesktopIdentity(context?: CommandContext) {
  const tab = desktopTabFromContext(context)
  if (!tab) return null
  return desktopIdentity({
    tabId: tab.id,
    title: tab.title,
    target: tab.desktopTarget,
    override: tab.desktopIdentity,
  })
}

function renameTabLabel(context?: CommandContext): string {
  const tabId = tabIdFromContext(context)
  const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
  if (tab?.filePath) return '重命名文件'
  if (tab && resolveConversationTab(tab)) return '重命名会话'
  return '重命名标签'
}

const documentModes = ['markdown', 'source', 'html', 'preview'] as const
function documentTab(context: CommandContext | undefined, mode: string) {
  const { tabs, activeTabId } = useTabStore.getState()
  const tab = tabs.find((item) => item.id === (tabIdFromContext(context) ?? activeTabId))
  return tab?.filePath &&
    (mode !== 'preview' || tab.type === 'remote-file') &&
    contentPresentation(tab)?.options.some((option) => option.id === mode)
    ? tab
    : undefined
}

export function createTabContextCommands(): Command[] {
  return [
    ...documentModes.map(
      (mode): Command => ({
        id: `workbench.openAs.${mode}`,
        label: {
          markdown: '以 Markdown 正文打开',
          source: '以源码打开',
          html: '用浏览器预览',
          preview: '查看图形预览',
        }[mode],
        category: '打开方式',
        enabled: (context) => Boolean(documentTab(context, mode)),
        action: async (context) => {
          const tab = documentTab(context, mode)
          if (!tab?.filePath) throw new Error('当前内容不支持此打开方式')
          if (tab.type === 'remote-file') {
            useTabStore
              .getState()
              .setEditorPresentation(tab.id, mode === 'source' ? 'source' : 'markdown')
            return
          }
          // Inspect the live rich document before unmounting; retain the same EditorStore buffer.
          if (tab.type === 'editor') await runEditorSaveGuard(tab.filePath)
          const stillCurrent = (): boolean =>
            useTabStore.getState().tabs.some((item) => item.id === tab.id) &&
            (!tab.workspaceRef ||
              workspaceRefKey(tab.workspaceRef) ===
                workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef))
          if (!stillCurrent()) throw new Error('文件所属项目已切换')
          if (isHtmlFilePath(tab.filePath)) {
            if (mode === 'html' && useEditorStore.getState().files[tab.filePath]?.dirty) {
              const result = await useEditorStore.getState().saveFile(tab.filePath)
              if (result !== 'saved' || useEditorStore.getState().files[tab.filePath]?.dirty)
                throw new Error('请先处理未保存内容或文件冲突，再预览网页')
            }
            if (!stillCurrent()) throw new Error('文件所属项目已切换')
            if (mode === 'html') await refreshLocalHtmlPreview(tab.filePath)
            if (!stillCurrent()) return
            await openLocalFile(tab.filePath, {
              restoreHtmlView: mode === 'html' ? 'browser' : 'editor',
            })
          } else if (mode !== 'html' && mode !== 'preview')
            useTabStore.getState().setEditorPresentation(tab.id, mode)
        },
      }),
    ),
    {
      id: 'workbench.toggleTabPinned',
      label: '固定标签',
      category: 'Tab',
      contextLabel: (context) => {
        const tabId = tabIdFromContext(context) ?? useTabStore.getState().activeTabId
        return useTabStore.getState().tabs.find((tab) => tab.id === tabId)?.pinned
          ? '解除固定'
          : '固定标签'
      },
      enabled: (context) => {
        const tabId = tabIdFromContext(context) ?? useTabStore.getState().activeTabId
        return useTabStore
          .getState()
          .tabs.some((tab) => tab.id === tabId && tab.type !== 'workspace-home')
      },
      action: (context) => {
        const state = useTabStore.getState()
        const tabId = tabIdFromContext(context) ?? state.activeTabId
        const tab = state.tabs.find((item) => item.id === tabId)
        if (!tab) throw new Error('标签页已不存在')
        state.setTabPinned(tab.id, !tab.pinned)
      },
    },
    {
      id: 'workbench.toggleTabMuted',
      label: '静音标签页',
      contextOnly: true,
      category: 'Tab',
      visible: (context) => context.target?.kind === 'tab' && context.target.tabType === 'browser',
      contextLabel: (context) =>
        isTabMuted(tabIdFromContext(context)) ? '取消静音标签页' : '静音标签页',
      action: async (context) => {
        const tabId = tabIdFromContext(context)
        if (tabId) await setTabsMuted([{ tabId }], !isTabMuted(tabId))
      },
    },
    {
      id: 'workbench.renameTab',
      label: '重命名标签',
      contextOnly: true,
      category: 'Tab',
      risk: 'local-write',
      contextLabel: renameTabLabel,
      enabled: (context) => Boolean(tabIdFromContext(context)),
      action: async (context) => {
        const tabId = tabIdFromContext(context)
        const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
        if (!tabId || !(await renameWorkbenchTab(tabId, context?.inputValue ?? null))) {
          throw new Error(
            tab?.filePath
              ? (useFsStore.getState().operationError ?? '文件重命名失败')
              : '标签页已不存在或名称为空',
          )
        }
      },
    },
    {
      id: 'workbench.setDesktopShortName',
      label: '改简称',
      contextOnly: true,
      category: 'Tab',
      risk: 'local-write',
      visible: (context) => Boolean(desktopTabFromContext(context)),
      action: (context) => {
        const tab = desktopTabFromContext(context)
        if (!tab) throw new Error('远程桌面标签已不存在')
        const shortName = normalizeTabShortName(context?.inputValue ?? '')
        if (!shortName) throw new Error('简称不能为空')
        useTabStore.getState().setDesktopIdentity(tab.id, { ...tab.desktopIdentity, shortName })
      },
    },
    {
      id: 'workbench.cycleDesktopColor',
      label: '换一个颜色',
      contextOnly: true,
      category: 'Tab',
      risk: 'local-write',
      visible: (context) => Boolean(desktopTabFromContext(context)),
      action: (context) => {
        const tab = desktopTabFromContext(context)
        if (!tab) throw new Error('远程桌面标签已不存在')
        const current =
          currentDesktopIdentity(context)?.color ??
          identityColorFor(tab.desktopTarget?.deviceId ?? tab.desktopTarget?.host ?? tab.id)
        useTabStore
          .getState()
          .setDesktopIdentity(tab.id, { ...tab.desktopIdentity, color: nextIdentityColor(current) })
      },
    },
    {
      id: 'workbench.resetDesktopIdentity',
      label: '恢复默认简称和颜色',
      contextOnly: true,
      category: 'Tab',
      risk: 'local-write',
      visible: (context) => Boolean(desktopTabFromContext(context)?.desktopIdentity),
      action: (context) => {
        const tab = desktopTabFromContext(context)
        if (!tab) throw new Error('远程桌面标签已不存在')
        useTabStore.getState().setDesktopIdentity(tab.id, null)
      },
    },
    ...(['copy-url', 'open-external'] as const).map(
      (action): Command => ({
        id: 'browser.' + action,
        label: action === 'copy-url' ? '复制当前网址' : '在系统浏览器中打开',
        category: '浏览器',
        contextOnly: true,
        enabled: (ctx) => {
          const id = tabIdFromContext(ctx)
          const tab = useTabStore.getState().tabs.find((t) => t.id === id)
          return (
            !!id &&
            tab?.type === 'browser' &&
            /^https?:\/\//i.test(useBrowserStore.getState().tabs[id]?.url ?? tab.initialUrl ?? '')
          )
        },
        action: async (ctx) => {
          const id = tabIdFromContext(ctx)
          if (!id) throw new Error('网页已关闭')
          const done = await window.cclinkStudio.browser.pageAction(id, action)
          if (action === 'open-external' && done)
            useToastStore.getState().show('已交给系统浏览器', 'success')
          if (action === 'copy-url') useToastStore.getState().show('已复制当前网址', 'success')
        },
      }),
    ),
    {
      id: 'workbench.duplicateTab',
      label: '复制此页',
      contextOnly: true,
      category: 'Tab',
      visible: (context) => {
        const tabId = tabIdFromContext(context)
        const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
        return Boolean(
          tab && !tab.localExternal && tab.type !== 'terminal' && tab.type !== 'terminal-record',
        )
      },
      enabled: (context) => {
        const tabId = tabIdFromContext(context)
        const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
        const enabled = !tab?.localExternal && (tab?.type === 'browser' || tab?.type === 'editor')
        return { enabled, reason: enabled ? undefined : '当前标签页不支持复制' }
      },
      action: (context) => {
        const tabId = tabIdFromContext(context)
        if (!tabId) throw new Error('标签页已不存在')
        useTabStore.getState().duplicateTab(tabId)
      },
    },
    {
      id: 'workbench.closeOtherTabs',
      label: '关闭其他 Tab',
      contextOnly: true,
      category: 'Tab',
      contextLabel: (context) => {
        const tabId = tabIdFromContext(context)
        const count = currentTabs().filter((tab) => tab.id !== tabId && !tab.pinned).length
        return count > 0 ? `关闭其他 Tab（${count} 个）` : '关闭其他 Tab'
      },
      enabled: (context) => {
        const tabId = tabIdFromContext(context)
        const tabs = currentTabs()
        return {
          enabled: Boolean(
            tabId &&
            tabs.some((tab) => tab.id === tabId) &&
            tabs.some((tab) => tab.id !== tabId && !tab.pinned),
          ),
          reason: '没有其他可关闭的标签页',
        }
      },
      action: async (context) => {
        const tabId = tabIdFromContext(context)
        if (!tabId) throw new Error('标签页已不存在')
        const tabs = currentTabs()
        if (!tabs.some((tab) => tab.id === tabId)) return
        const ids = tabs
          .filter((tab) => tab.id !== tabId && !tab.pinned)
          .map((tab) => tab.id)
          .reverse()
        await closeTabsWithDraftPolicy(ids)
      },
    },
    {
      id: 'workbench.closeTabsToRight',
      label: '关闭右侧 Tab',
      contextOnly: true,
      category: 'Tab',
      contextLabel: (context) => {
        const tabId = tabIdFromContext(context)
        const tabs = currentTabs()
        const index = tabs.findIndex((tab) => tab.id === tabId)
        const count = index < 0 ? 0 : tabs.slice(index + 1).filter((tab) => !tab.pinned).length
        return count > 0 ? `关闭右侧 Tab（${count} 个）` : '关闭右侧 Tab'
      },
      enabled: (context) => {
        const tabId = tabIdFromContext(context)
        const tabs = currentTabs()
        const index = tabs.findIndex((tab) => tab.id === tabId)
        return {
          enabled: index >= 0 && tabs.slice(index + 1).some((tab) => !tab.pinned),
          reason: index < 0 ? '标签页已关闭' : '右侧没有可关闭的标签页',
        }
      },
      action: async (context) => {
        const tabId = tabIdFromContext(context)
        const tabs = currentTabs()
        const index = tabs.findIndex((tab) => tab.id === tabId)
        if (index < 0) throw new Error('标签页已不存在')
        await closeTabsWithDraftPolicy(
          tabs
            .slice(index + 1)
            .filter((tab) => !tab.pinned)
            .map((tab) => tab.id)
            .reverse(),
          'close-right',
        )
      },
    },
  ]
}

export const tabMenuContributions: MenuContribution[] = [
  ...documentModes.map(
    (mode): MenuContribution => ({
      id: `tab.open-as-${mode}`,
      targetKinds: ['tab'],
      group: '30-open',
      order: 11,
      commandId: `workbench.openAs.${mode}`,
      when: (context) => {
        const tab = useTabStore
          .getState()
          .tabs.find((item) => item.id === tabIdFromContext(context))
        const view = tab && contentPresentation(tab)
        return Boolean(
          view &&
          view.options.length > 1 &&
          view.selected !== mode &&
          view.options.some((option) => option.id === mode),
        )
      },
    }),
  ),
  {
    id: 'tab.pin',
    targetKinds: ['tab'],
    group: '20-edit',
    order: 20,
    commandId: 'workbench.toggleTabPinned',
    icon: '⚑',
  },
  {
    id: 'tab.mute',
    targetKinds: ['tab'],
    group: '20-edit',
    order: 25,
    commandId: 'workbench.toggleTabMuted',
    icon: '♪',
  },
  {
    id: 'tab.rename',
    when: (context) => {
      const tab = currentTabs().find((item) => item.id === tabIdFromContext(context))
      return !tab?.localExternal && tab?.type !== 'folder-browser'
    },
    targetKinds: ['tab'],
    group: '20-edit',
    order: 10,
    commandId: 'workbench.renameTab',
    icon: '✎',
    inlineInput: {
      ariaLabel: '标签页名称',
      initialValue: (context) => {
        const tabId = tabIdFromContext(context)
        return useTabStore.getState().tabs.find((item) => item.id === tabId)?.title ?? ''
      },
    },
  },
  {
    id: 'tab.desktop-short-name',
    targetKinds: ['tab'],
    group: '20-edit',
    order: 30,
    commandId: 'workbench.setDesktopShortName',
    icon: '✎',
    when: (context) => Boolean(desktopTabFromContext(context)),
    inlineInput: {
      ariaLabel: '远程桌面简称（最多 2 个字）',
      initialValue: (context) => currentDesktopIdentity(context)?.text ?? '',
    },
  },
  {
    id: 'tab.desktop-color',
    targetKinds: ['tab'],
    group: '20-edit',
    order: 31,
    commandId: 'workbench.cycleDesktopColor',
    icon: '◐',
    when: (context) => Boolean(desktopTabFromContext(context)),
  },
  {
    id: 'tab.desktop-identity-reset',
    targetKinds: ['tab'],
    group: '20-edit',
    order: 32,
    commandId: 'workbench.resetDesktopIdentity',
    icon: '↺',
    when: (context) => Boolean(desktopTabFromContext(context)?.desktopIdentity),
  },
  ...(['copy-url', 'open-external'] as const).map(
    (action, index): MenuContribution => ({
      id: 'tab.' + action,
      targetKinds: ['tab'],
      group: '40-copy',
      order: 5 + index,
      commandId: 'browser.' + action,
      icon: index ? '↗' : '⧉',
      when: (ctx) =>
        useTabStore
          .getState()
          .tabs.some((t) => t.id === tabIdFromContext(ctx) && t.type === 'browser'),
    }),
  ),
  {
    id: 'tab.duplicate',
    targetKinds: ['tab'],
    group: '40-copy',
    order: 10,
    commandId: 'workbench.duplicateTab',
    icon: '📋',
  },
  {
    id: 'tab.save-as',
    targetKinds: ['tab'],
    group: '40-copy',
    order: 15,
    commandId: 'workbench.saveAs',
    icon: '💾',
    when: (context) => {
      const tabId = tabIdFromContext(context)
      return useTabStore.getState().tabs.find((tab) => tab.id === tabId)?.type === 'editor'
    },
  },
  {
    id: 'tab.copy-absolute-path',
    targetKinds: ['tab'],
    group: '40-copy',
    order: 20,
    commandId: 'fileTree.copyAbsolutePath',
    icon: '📋',
    when: isLocalFileBackedTab,
  },
  {
    id: 'tab.copy-relative-path',
    targetKinds: ['tab'],
    group: '40-copy',
    order: 30,
    commandId: 'fileTree.copyRelativePath',
    icon: '↳',
    when: isLocalFileBackedTab,
  },
  {
    id: 'tab.move-to-new-window',
    targetKinds: ['tab'],
    group: '90-manage',
    order: 5,
    commandId: 'workbench.moveTabToNewWindow',
    icon: '↗',
    when: (context) => {
      const tabId = tabIdFromContext(context)
      return useTabStore.getState().tabs.find((tab) => tab.id === tabId)?.type === 'browser'
    },
  },
  {
    id: 'tab.close',
    targetKinds: ['tab'],
    group: '90-manage',
    order: 10,
    commandId: 'workbench.closeTab',
    icon: '✕',
  },
  {
    id: 'tab.close-others',
    targetKinds: ['tab'],
    group: '90-manage',
    order: 20,
    commandId: 'workbench.closeOtherTabs',
    icon: '✕',
  },
  {
    id: 'tab.close-right',
    targetKinds: ['tab'],
    group: '90-manage',
    order: 30,
    commandId: 'workbench.closeTabsToRight',
    icon: '→',
  },
  {
    id: 'tab.reopen-closed',
    targetKinds: ['tab'],
    group: '95-recover',
    order: 10,
    commandId: 'workbench.reopenClosedTab',
    icon: '↺',
  },
]
