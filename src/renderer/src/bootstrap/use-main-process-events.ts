import { useFsStore } from '../stores/fs-store'
import { useBoardActivity } from '../features/eda/board-activity'
import { useEffect } from 'react'
import { fileTabDraft } from '../features/local-browse/local-file-draft'
import { useAppPageStore } from '../stores/app-page-store'
import { useAgentStore } from '../stores/agent-store'
import { useAndroidStore } from '../stores/android-store'
import { openAgentFileTab, useTabStore } from '../stores/tab-store'
import { useSettingsStore } from '../stores/settings-store'
import { refreshMcp } from '../stores/external-mcp-store'
import { notifyAgentRolesChanged } from '../features/agent-profiles/use-agent-profiles'
import { useUpdateStore } from '../stores/update-store'

/** 订阅主进程推送事件，并写入 renderer stores。 */
export function useMainProcessEvents(): void {
  useEffect(
    () =>
      window.cclinkStudio.botSupervisor.onChanged((event) => {
        // Enabling the project creates Bot/ outside the renderer file operations.
        if (!event.taskId) void useFsStore.getState().refreshWorkspace()
      }),
    [],
  )
  useEffect(() => {
    const setStoreInstall = useAndroidStore.getState().setStoreInstall
    const offProgress = window.cclinkStudio.android.onStoreInstallProgress((msg) => {
      setStoreInstall({ phase: 'installing', message: msg })
    })
    return () => {
      offProgress()
    }
  }, [])

  useEffect(() => {
    // The Agent's workbench_open_file / schematic_edit: show the file in Studio's own tab, the
    // same way a click in the file tree does (ADR 0054: nothing opens in an outside program).
    const pending = new Map<string, string>()
    const releaseBackground = () => {
      for (const [path, ticket] of pending) {
        if (
          !document.hidden &&
          useAppPageStore.getState().page === 'workbench' &&
          useTabStore.getState().getActiveTab()?.filePath === path
        )
          continue
        pending.delete(path)
        void window.cclinkStudio.eda.respondBoardView(ticket, 'background').catch(() => false)
      }
    }
    // A switch while awaiting paint must release the same ticket, even if React unmounts the canvas.
    const offTabs = useTabStore.subscribe(releaseBackground)
    const offPages = useAppPageStore.subscribe(releaseBackground)
    document.addEventListener('visibilitychange', releaseBackground)
    const offOpen = window.cclinkStudio.eda.onOpenFileRequest((request) => {
      const { path, workspaceKey, conversationId, board } = request
      if (board) {
        useBoardActivity.getState().receive(request)
        if (board.phase === 'applied' && board.ticket) {
          pending.set(path, board.ticket)
          releaseBackground()
        } else if (board.phase === 'failed') pending.delete(path)
      }
      const name = path.split(/[\\/]/).at(-1) ?? path
      const dot = name.lastIndexOf('.')
      openAgentFileTab(
        fileTabDraft(
          {
            name,
            path,
            type: 'file',
            extension: dot > 0 ? name.slice(dot).toLowerCase() : undefined,
          },
          workspaceKey,
        ),
        workspaceKey,
        !board &&
          (!conversationId || useAgentStore.getState().activeConversationId === conversationId),
      )
    })
    return () => {
      offOpen()
      offTabs()
      offPages()
      document.removeEventListener('visibilitychange', releaseBackground)
    }
  }, [])

  useEffect(() => {
    const store = useUpdateStore.getState()
    // If main is not ready yet, it publishes the snapshot once its handlers are registered.
    void store.hydrate().catch(() => undefined)
    const offUpdate = window.cclinkStudio.update.onSnapshotChanged((event) => {
      useUpdateStore.getState().setSnapshot(event.snapshot)
    })
    return () => {
      offUpdate()
    }
  }, [])

  useEffect(() => {
    if (typeof window.cclinkStudio.settings.onChanged !== 'function') return
    const offSettings = window.cclinkStudio.settings.onChanged((event) => {
      useSettingsStore.getState().applyChangedEvent(event)
      if (event.source === 'file-sync') {
        notifyAgentRolesChanged()
        void refreshMcp().catch(() => undefined)
      }
    })
    return () => {
      offSettings()
    }
  }, [])
}
