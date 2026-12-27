import { getWritingSave } from '../../features/promotion/writing-store'
import { updateSearch } from '../../features/global-search/search-store'
import { macKeyboard, macShortcut } from '@shared/keybindings'
import { runBrowserFind } from '../../features/browser/browser-find-controller'
import { getKicadSurface } from '../../features/eda/kicad-surface'
import type { Command } from '../../stores/command-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import {
  getEditorContextSurface,
  getEmbeddedEditorSurface,
} from '../../features/context-actions/editor-context-surface'
import { getTerminalContextSurface } from '../../features/context-actions/terminal-context-surface'
import type { CommandContext } from '../../features/context-actions/context-target'
import { useCommandStore } from '../../stores/command-store'
import { saveEditorAs } from '../../utils/save-editor-as'
import { getRemoteFileDraft } from '../../utils/remote-file-draft-registry'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import { getMediaProjectDraft } from '../../features/media-production/media-project-draft-registry'
import { getScheduledTaskDraft } from '../../features/scheduled-tasks/scheduled-task-draft-registry'

function resolveFindSurface(
  context?: CommandContext,
): { openFind: () => void; moveFind?: (direction: 1 | -1) => void } | null | undefined {
  if (context?.target?.kind === 'editor') {
    return getEditorContextSurface(context.target.tabId)
  }
  if (context?.target?.kind === 'terminal') {
    return getTerminalContextSurface(context.target.sessionId)
  }
  const tab = useTabStore.getState().getActiveTab()
  if (tab?.type === 'workspace-home') return getEmbeddedEditorSurface()
  if (tab?.type === 'editor') return getEditorContextSurface(tab.id)
  if (tab?.type === 'terminal' && tab.terminal?.sessionId) {
    return getTerminalContextSurface(tab.terminal.sessionId)
  }
  if (tab?.type === 'browser') {
    return {
      moveFind: (direction) => {
        const session = useBrowserFindStore.getState().sessions[tab.id]
        if (session?.open && session.matches > 0)
          void runBrowserFind(tab.id, { forward: direction === 1, findNext: true })
      },
      openFind: () => useBrowserFindStore.getState().open(tab.id),
    }
  }
  if (tab?.type === 'file-preview') return getKicadSurface(tab.id)
  return null
}

/** 右键菜单用它指向的标签页，其他入口用当前标签页；嵌在页面里的编辑器没有自己的标签页，不支持。 */
function resolveSaveAsTab(context?: CommandContext) {
  const target = context?.target
  const { tabs, getActiveTab } = useTabStore.getState()
  const tab =
    target?.kind === 'tab' || target?.kind === 'editor' || target?.kind === 'markdown-selection'
      ? tabs.find((item) => item.id === target.tabId)
      : getActiveTab()
  return tab?.type === 'editor' ? tab : null
}

export function createWorkbenchCommands(standard = false): Command[] {
  const extra: Command[] = []
  if (macKeyboard()) {
    for (const forward of [true, false]) {
      extra.push({
        id: forward ? 'workbench.findNext' : 'workbench.findPrevious',
        category: '工作台',
        label: forward ? '下一处匹配' : '上一处匹配',
        ...macShortcut('workbench', {
          code: 'KeyG',
          modifiers: forward ? ['primary'] : ['primary', 'shift'],
        }),
        enabled: () => ({
          enabled: !!resolveFindSurface()?.moveFind,
          reason: '请先在当前内容中查找',
        }),
        action: () => resolveFindSurface()?.moveFind?.(forward ? 1 : -1),
      })
    }
    const search = () =>
      document.querySelector<HTMLInputElement>(
        '.remote-tree-search input,.search-panel .sidebar-search-input',
      )
    extra.push({
      id: 'workbench.showSearch',
      label: '聚焦项目搜索',
      category: '工作台',
      ...macShortcut('global'),
      enabled: () => ({ enabled: !!search(), reason: '请先打开支持搜索的项目文件面板' }),
      action: () => search()?.focus(),
    })
  }
  return [
    ...extra,
    {
      id: 'workbench.personalMemory',
      label: '打开个人记忆',
      category: '工作台',
      risk: 'read',
      action: () => {
        const app = useAppPageStore.getState()
        if (app.page === 'memory') app.showWorkbench({ restoreWorkspace: false })
        else app.openMemory()
      },
    },
    {
      id: 'workbench.wechatInbox',
      label: '个人微信',
      category: '工作台',
      risk: 'read',
      enabled: () => ({
        enabled: useWorkspaceStore.getState().activeWorkspaceRef.kind === 'local',
        reason: '请先打开本地项目',
      }),
      action: () => {
        if (useWorkspaceStore.getState().activeWorkspaceRef.kind === 'local') {
          useAppPageStore.getState().openWechat()
        }
      },
    },
    {
      id: 'workbench.globalSearch',
      label: '全局搜索',
      category: '工作台',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyP', modifiers: ['primary'] }],
      },
      action: () => {
        useCommandStore.getState().closePalette()
        updateSearch({ open: true })
      },
    },
    {
      id: 'workbench.showCommands',
      label: '显示命令面板',
      category: '工作台',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyP', modifiers: ['primary', 'shift'] }],
      },
      action: () => useCommandStore.getState().togglePalette(),
    },
    {
      id: 'workbench.save',
      label: '保存当前内容',
      category: '文件',
      configurable: true,
      shortcutPolicy: {
        scope: 'workbench',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyS', modifiers: ['primary'] }],
      },
      enabled: () => {
        const tab = useTabStore.getState().getActiveTab()
        const enabled =
          (tab?.type === 'editor' && Boolean(getEditorContextSurface(tab.id)?.save)) ||
          (tab?.type === 'workspace-home' && Boolean(getEmbeddedEditorSurface()?.save)) ||
          (tab?.type === 'promotion' && Boolean(getWritingSave(tab))) ||
          (tab?.type === 'remote-file' && Boolean(getRemoteFileDraft(tab.id))) ||
          (tab?.type === 'media-production' && Boolean(getMediaProjectDraft(tab.id))) ||
          (tab?.type === 'scheduled-task' && Boolean(getScheduledTaskDraft(tab.id))) ||
          (tab?.type === 'file-preview' && Boolean(getKicadSurface(tab.id)))
        return { enabled, reason: '当前内容不支持保存' }
      },
      action: async () => {
        const tab = useTabStore.getState().getActiveTab()
        if (tab?.type === 'editor') {
          const save = getEditorContextSurface(tab.id)?.save
          if (!save) throw new Error('当前编辑器尚未就绪')
          await save()
          return
        }
        if (tab?.type === 'workspace-home') {
          const save = getEmbeddedEditorSurface()?.save
          if (!save) throw new Error('当前编辑器尚未就绪')
          await save()
          return
        }
        if (tab?.type === 'promotion' && tab.writing) {
          const save = getWritingSave(tab)
          if (!save) throw Error('当前稿件尚未就绪')
          await save()
          return
        }
        if (tab?.type === 'remote-file') {
          const draft = getRemoteFileDraft(tab.id)
          if (!draft) throw new Error('当前远程文件尚未就绪')
          await draft.save()
          return
        }
        if (tab?.type === 'media-production') {
          const draft = getMediaProjectDraft(tab.id)
          if (!draft) throw new Error('当前宣发视频工程尚未就绪')
          await draft.save()
          return
        }
        if (tab?.type === 'scheduled-task') {
          const draft = getScheduledTaskDraft(tab.id)
          if (!draft) throw new Error('当前定时任务尚未就绪')
          await draft.save()
          return
        }
        if (tab?.type === 'file-preview') {
          const schematic = getKicadSurface(tab.id)
          if (schematic) {
            await schematic.save()
            return
          }
        }
        throw new Error('当前内容不支持保存')
      },
    },
    {
      id: 'workbench.saveAs',
      label: '另存为…',
      category: '文件',
      configurable: true,
      shortcutPolicy: {
        scope: 'workbench',
        inputPolicy: 'allow',
        defaultBindings: standard ? [{ code: 'KeyS', modifiers: ['primary', 'shift'] }] : [],
      },
      enabled: (context) => ({
        enabled: Boolean(resolveSaveAsTab(context)),
        reason: '当前内容不支持另存为',
      }),
      action: async (context) => {
        const tab = resolveSaveAsTab(context)
        if (!tab) throw new Error('当前内容不支持另存为')
        await saveEditorAs({ tabId: tab.id, filePath: tab.filePath })
      },
    },
    {
      id: 'workbench.find',
      label: '查找当前内容',
      category: '工作台',
      configurable: true,
      shortcutPolicy: {
        scope: 'workbench',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyF', modifiers: ['primary'] }],
      },
      enabled: (context) => ({
        enabled: Boolean(resolveFindSurface(context)),
        reason: '当前内容不支持查找',
      }),
      action: (context) => {
        const surface = resolveFindSurface(context)
        if (!surface) throw new Error('当前内容不支持查找')
        surface.openFind()
      },
    },
  ]
}
