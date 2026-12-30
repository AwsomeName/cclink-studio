import { runOpenCodeAction } from '../stores/opencode-status-store'
import { useSettingsStore } from '../stores/settings-store'
import { listenForExternalOpen } from '../features/local-browse/open-local-path'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from '../stores/workspace-store'
import { useEffect, useState } from 'react'
import { useAppPageStore } from '../stores/app-page-store'
import { useFixedSpacesStore } from '../features/workspace-open/fixed-spaces-store'
import { showWorkspaceHome } from '../features/workspace-open/workspace-home-navigation'
import {
  useAgentStore,
  useBrowserStore,
  useEditorStore,
  useFsStore,
  useTabStore,
  useUIStore,
} from '../stores'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
  getWorkspaceStateOwnerKey,
  setWorkspaceStatePath,
  setWorkspaceRestoreBlocked,
} from '../utils/workspace-state'
import {
  restoreWorkspaceState,
  type WorkspaceBootstrapDeps,
  type WorkspaceBootstrapResult,
} from './workspace-bootstrap-core'
import {
  waitForOptionalRuntime,
  hydrateWorkspaceConversations,
  persistRuntimeSections,
  reconcileAgentRuntimeStatuses,
  reconcileTerminalRuntimeStatuses,
} from '../utils/workspace-runtime'
import { runOpenProjectsBootstrapOnce } from '../stores/open-projects-store'
import { hydrateRecentlyClosedTabs } from '../features/tab-recovery/recently-closed-store'
import { restoreCclinkConnectionForOpenProjects } from '../features/cclink-remote/cclink-connection-policy'
import { recoverPendingFileRelocations } from '../features/file-relocation/file-relocation-transition'
import { createWorkspaceLayoutRestore } from '../stores/ui-store'

export type { WorkspaceBootstrapDeps } from './workspace-bootstrap-core'
export { restoreWorkspaceState } from './workspace-bootstrap-core'

let workspaceBootstrapPromise: Promise<WorkspaceBootstrapResult> | null = null

export function createWorkspaceBootstrapDeps(): WorkspaceBootstrapDeps {
  let target: ReturnType<typeof captureActiveWorkspaceTarget> | undefined
  return {
    setRestoreBlocked: setWorkspaceRestoreBlocked,
    ownerKey: getWorkspaceStateOwnerKey,
    isCurrent: () => !!target && isWorkspaceTargetCurrent(target),
    getSettings: async () => {
      const settings = await window.cclinkStudio.settings.getAll().catch(() => null)
      // Empty workspace hydration allocates its first conversation before the panels mount.
      if (settings && useSettingsStore.getState().loading)
        useSettingsStore.setState((state) => ({
          settings: { ...state.settings, runtimeOrders: settings.runtimeOrders },
        }))
      if (settings?.runtimeOrders?.local?.[0] === 'opencode')
        await waitForOptionalRuntime('Agent', runOpenCodeAction({ action: 'status' }))
      return settings
    },
    ensureDefaultWorkspace: () => window.cclinkStudio.workspaceState.ensureDefaultWorkspace(),
    reportWorkspaceError: (error) => useFsStore.setState({ error }),
    resolveWorkspacePath: async (workspacePath) => {
      const result = await window.cclinkStudio.workspaceState.resolveLocalWorkspace(workspacePath)
      return result.valid ? result.workspacePath : null
    },
    getWorkspaceState: (workspacePath) => {
      target = captureActiveWorkspaceTarget()
      return window.cclinkStudio.workspaceState.get(workspacePath, getWorkspaceStateOwnerKey())
    },
    setWorkspacePath: setWorkspaceStatePath,
    beginRestore: beginWorkspaceStateRestore,
    endRestore: endWorkspaceStateRestore,
    hydrateLayout: (value) => useUIStore.getState().hydrateFromWorkspaceState(value),
    createLayoutRestore: createWorkspaceLayoutRestore,
    hydrateBrowserTabs: (value) => useBrowserStore.getState().hydrateFromWorkspaceState(value),
    hydrateTabs: (value, workspaceRef) =>
      useTabStore.getState().hydrateFromWorkspaceState(value, { workspaceRef }),
    hydrateRecentlyClosedTabs,
    hydrateEditorDrafts: (value) => useEditorStore.getState().hydrateFromWorkspaceState(value),
    hydrateFileTree: (value) => useFsStore.getState().hydrateFromWorkspaceState(value),
    hydrateAgentConversations: hydrateWorkspaceConversations,
    getHydratedAgentConversations: () => {
      const state = useAgentStore.getState()
      return {
        conversations: state.conversations,
        conversationOrder: state.conversationOrder,
        activeConversationId: state.activeConversationId,
      }
    },
    initWorkspace: (workspacePath, settings) =>
      useFsStore.getState().initWorkspace(workspacePath, settings),
    refreshWorkspace: () => useFsStore.getState().refreshWorkspace(),
    warn: (message, error) => console.warn(message, error),
  }
}

export function runWorkspaceBootstrapOnce(
  depsFactory: () => WorkspaceBootstrapDeps = createWorkspaceBootstrapDeps,
): Promise<WorkspaceBootstrapResult> {
  if (!workspaceBootstrapPromise) {
    workspaceBootstrapPromise = restoreWorkspaceState(depsFactory()).catch((error: unknown) => {
      workspaceBootstrapPromise = null
      throw error
    })
  }
  return workspaceBootstrapPromise
}

export function resetWorkspaceBootstrapForTests(): void {
  workspaceBootstrapPromise = null
}

/** 启动时从 main process 恢复工作台状态，再挂载工作区 UI。 */
export function useWorkspaceBootstrap(): boolean {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function bootstrap(): Promise<void> {
      // Initialize role bindings independently of the last active workspace.
      await window.cclinkStudio.workspaceState
        .ensurePersonalSpace()
        .then((spaces) => {
          useFixedSpacesStore.setState({ spaces })
        })
        .catch((error) => {
          console.warn('[FixedSpaces] 个人空间暂不可用，保留其他入口', error)
        })
      const startup = await window.cclinkStudio.fs?.externalOpenStartup?.().catch(() => null)
      if (cancelled) return
      const result = await runWorkspaceBootstrapOnce(() => ({
        ...createWorkspaceBootstrapDeps(),
        externalWorkspace: startup?.workspacePath,
        openUnfiled: Boolean(startup?.hasFiles && !useFixedSpacesStore.getState().spaces?.personal),
      }))
      // A new user with nothing to restore starts at first use; nothing exists until confirmed.
      // So does an install whose old My Space binding pointed at another project's folder.
      const fixedState = useFixedSpacesStore.getState()
      if (
        !startup?.hasFiles &&
        fixedState.spaces &&
        !fixedState.spaces.personal &&
        (!result.workspacePath || fixedState.spaces.importSuggestion)
      )
        useFixedSpacesStore.setState({ firstUse: true })
      if (
        result.canPersistRuntime &&
        useAppPageStore.getState().page === 'workbench' &&
        result.workspacePath === useFixedSpacesStore.getState().spaces?.personal?.workspacePath &&
        useTabStore
          .getState()
          .tabs.every((tab) => tab.type === 'workspace-home' && !tab.settingsSection)
      ) {
        showWorkspaceHome({ kind: 'local', path: result.workspacePath! }, 'system')
      }
      if (result.canPersistRuntime && result.workspacePath) {
        await recoverPendingFileRelocations(result.workspacePath, () =>
          useFsStore.getState().refreshWorkspace(),
        ).catch((error) => console.warn('[FileRelocation] 启动恢复失败:', error))
      }
      if (result.canPersistRuntime) {
        const activation = captureActiveWorkspaceTarget()
        const owner = getWorkspaceStateOwnerKey()
        await Promise.allSettled([
          waitForOptionalRuntime(
            'Terminal',
            reconcileTerminalRuntimeStatuses(result.workspacePath),
          ),
          waitForOptionalRuntime('Agent', reconcileAgentRuntimeStatuses(result.workspacePath)),
        ])
        if (isWorkspaceTargetCurrent(activation) && getWorkspaceStateOwnerKey() === owner)
          await persistRuntimeSections(result.workspacePath, activation.ref)
      }
      const fsState = useFsStore.getState()
      await runOpenProjectsBootstrapOnce(fsState.workspacePath, fsState.recentWorkspacePaths)
      if (!cancelled) {
        setReady(true)
        // 本地工作台先就绪；后台只为确实仍处于“打开”状态的远程项目恢复连接。
        void restoreCclinkConnectionForOpenProjects()
      }
    }

    void bootstrap()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (ready) return listenForExternalOpen()
  }, [ready])

  return ready
}
