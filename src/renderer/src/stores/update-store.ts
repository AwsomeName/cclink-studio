import { isAutomaticInstallPhase } from '@shared/update'
import {
  canStopTasks,
  preparePanel,
  stopSelectedTasks,
  verifySelection,
  type PanelPreparation,
} from '../features/update/update-tasks'
import { getWorkspaceOwnerRevision } from '../utils/workspace-state'
import { create } from 'zustand'
import type {
  ManualUpdateAction,
  UpdateCommandResult,
  UpdateSnapshot,
  UpdateInstallPreparation,
} from '@shared/update'

const initialSnapshot: UpdateSnapshot = {
  schemaVersion: 1,
  phase: 'idle',
  operationId: null,
  currentVersion: '未知',
  track: 'stable',
  availableRelease: null,
  progress: null,
  lastCheckedAt: null,
  ignoredVersion: null,
  error: null,
}

interface UpdateState {
  snapshot: UpdateSnapshot
  panelOpen: boolean
  hydrated: boolean
  manualInstallerBusy: boolean
  manualInstallerError: string | null
  installPreparation: PanelPreparation | null
  installBusy: boolean
  installAndRestart: () => Promise<void>
  /** Ends exactly the terminals listed in the panel, then installs without asking again. */
  endTerminalsAndInstall: () => Promise<void>
  stopTasksAndInstall: () => Promise<void>
  setSnapshot: (snapshot: UpdateSnapshot) => void
  openPanel: () => void
  closePanel: () => void
  hydrate: () => Promise<void>
  check: () => Promise<UpdateCommandResult>
  startDownload: () => Promise<UpdateCommandResult>
  startDownloadInBackground: () => Promise<UpdateCommandResult>
  cancelDownload: () => Promise<UpdateCommandResult>
  defer: () => Promise<UpdateCommandResult>
  ignoreVersion: () => Promise<UpdateCommandResult>
  manualAction: (action: ManualUpdateAction['action']) => Promise<void>
  openManualInstaller: () => Promise<boolean>
}

export const useUpdateStore = create<UpdateState>((set, get) => {
  const apply = (result: UpdateCommandResult): UpdateCommandResult => {
    set({ snapshot: result.snapshot })
    return result
  }
  const install = async (action: 'check' | 'tasks' | 'terminals') => {
    const { snapshot, installBusy, manualInstallerBusy, installPreparation: shown } = get()
    if (
      snapshot.phase !== 'readyToInstall' ||
      !snapshot.canInstallAutomatically ||
      snapshot.readyCheck === 'checking' ||
      installBusy ||
      manualInstallerBusy
    )
      return
    const owner = getWorkspaceOwnerRevision()
    const matches = (s: UpdateSnapshot) =>
      s.phase === 'readyToInstall' &&
      s.canInstallAutomatically &&
      s.operationId === snapshot.operationId &&
      owner === getWorkspaceOwnerRevision()
    const sessionIds = endableTerminalIds(shown)
    if (action === 'tasks' && !canStopTasks(shown)) return
    if (action === 'terminals' && !sessionIds.length) return
    if (action !== 'check' && (!shown || !matches(shown.snapshot))) {
      set({ installPreparation: null, manualInstallerError: '更新已变化，请重新检查' })
      return
    }
    set({
      installBusy: true,
      manualInstallerError: null,
      ...(action === 'check' ? { panelOpen: false, installPreparation: null } : {}),
    })
    let failure = '安装请求失败，请稍后重试'
    const show = (p: PanelPreparation, message: string | null = null) => {
      set({
        panelOpen: true,
        snapshot: p.snapshot,
        installPreparation: p,
        manualInstallerError: message,
      })
    }
    try {
      if (action === 'tasks' && shown?.tasks) {
        failure = '未能确认任务状态，请重新检查'
        const fresh = await preparePanel()
        const verified = await verifySelection(shown.tasks, fresh)
        if (!matches(fresh.snapshot) || !matches(get().snapshot)) {
          set({
            installPreparation: null,
            manualInstallerError: '更新或工作空间已变化，请重新检查',
          })
          return
        }
        if (!verified) {
          show(fresh, '工作现场已变化，请重新确认')
          return
        }
        if (
          fresh.tasks?.length &&
          !(await stopSelectedTasks(fresh.tasks, (tasks) =>
            set({ installPreparation: { ...fresh, tasks } }),
          ))
        ) {
          set({ manualInstallerError: '部分任务未确认停止，已暂停安装' })
          return
        }
      }
      if (action === 'terminals') {
        failure = '有终端没能结束，请点“查看”处理后重试'
        for (const sessionId of sessionIds) {
          const result = await window.cclinkStudio.terminal.terminatePty(sessionId)
          if (!result.success) throw Error(result.error)
        }
      }
      failure = '安装请求失败，请稍后重试'
      let token =
        action === 'check' && shown && matches(shown.snapshot) ? shown.confirmationToken : null
      if (!token) {
        const p = await preparePanel()
        if (action === 'check' && !p.ok) {
          show(p)
          return
        }
        if (!matches(p.snapshot) || !matches(get().snapshot)) {
          set({
            panelOpen: true,
            installPreparation: null,
            manualInstallerError: '更新或工作空间已变化，请重新检查',
          })
          return
        }
        if (!p.ok || p.impacts.length) {
          show(p, action === 'tasks' ? '复查发现还有待处理事项，已暂停安装' : null)
          return
        }
        token = p.confirmationToken
      }
      if (!token) {
        set({ panelOpen: true, manualInstallerError: '安装检查未获得确认，请重试' })
        return
      }
      set({ panelOpen: false, installPreparation: null })
      const result = await window.cclinkStudio.update.installAndRestart({
        confirmationToken: token,
      })
      set({
        snapshot: result.snapshot,
        panelOpen: !result.ok,
        manualInstallerError:
          result.ok || result.snapshot.error ? null : '安装确认已过期或条件已变化，请重新确认',
      })
    } catch {
      set({ panelOpen: true, manualInstallerError: failure })
    } finally {
      set({ installBusy: false })
    }
  }
  return {
    snapshot: initialSnapshot,
    panelOpen: false,
    hydrated: false,
    manualInstallerBusy: false,
    manualInstallerError: null,
    installPreparation: null,
    installBusy: false,
    setSnapshot: (snapshot) =>
      set((state) => {
        const initialFailure =
          !state.hydrated &&
          !state.installBusy &&
          snapshot.phase === 'readyToInstall' &&
          snapshot.error?.code === 'install_failed'
        return {
          snapshot,
          hydrated: true,
          panelOpen: isAutomaticInstallPhase(snapshot.phase)
            ? false
            : state.panelOpen ||
              initialFailure ||
              (isAutomaticInstallPhase(state.snapshot.phase) && !!snapshot.error),
        }
      }),
    openPanel: () => {
      if (!get().installBusy && !isAutomaticInstallPhase(get().snapshot.phase))
        set({ panelOpen: true, manualInstallerError: null })
    },
    closePanel: () => {
      if (
        !get().installBusy &&
        !get().manualInstallerBusy &&
        !get().snapshot.manualVerifying &&
        !isAutomaticInstallPhase(get().snapshot.phase)
      ) {
        if (get().snapshot.manualGuide) void get().defer()
        const hadConfirmation = Boolean(get().installPreparation?.confirmationToken)
        set({ panelOpen: false, manualInstallerError: null, installPreparation: null })
        if (hadConfirmation) void window.cclinkStudio.update.defer().catch(() => undefined)
      }
    },
    endTerminalsAndInstall: () => install('terminals'),
    stopTasksAndInstall: () => install('tasks'),
    installAndRestart: () => install('check'),
    hydrate: async () => {
      const previous = get().snapshot
      const snapshot = await window.cclinkStudio.update.getSnapshot()
      if (get().snapshot !== previous) return
      get().setSnapshot(snapshot)
    },
    check: async () => apply(await window.cclinkStudio.update.check()),
    startDownload: async () => apply(await window.cclinkStudio.update.startDownload()),
    startDownloadInBackground: async () => {
      set({ panelOpen: false, manualInstallerError: null })
      return apply(await window.cclinkStudio.update.startDownload())
    },
    cancelDownload: async () => apply(await window.cclinkStudio.update.cancelDownload()),
    defer: async () => apply(await window.cclinkStudio.update.defer()),
    ignoreVersion: async () => apply(await window.cclinkStudio.update.ignoreVersion()),
    manualAction: async (action) => {
      const guideId = get().snapshot.manualGuide?.id
      if (!guideId || get().manualInstallerBusy) return
      set({ manualInstallerBusy: true, manualInstallerError: null })
      try {
        const result = await window.cclinkStudio.update.manualAction({ action, guideId })
        set({
          snapshot: result.snapshot,
          panelOpen: !isAutomaticInstallPhase(result.snapshot.phase),
        })
      } catch {
        set({ manualInstallerError: '未能确认工作现场，请重新检查。' })
      } finally {
        set({ manualInstallerBusy: false })
      }
    },
    openManualInstaller: async () => {
      if (get().manualInstallerBusy) return false
      set({ manualInstallerBusy: true, manualInstallerError: null, installPreparation: null })
      try {
        const result = await window.cclinkStudio.update.openManualInstaller()
        set({
          snapshot: result.snapshot,
          manualInstallerError: result.snapshot.error ? null : (result.error?.userMessage ?? null),
        })
        return result.ok
      } catch {
        set({ manualInstallerError: '未能确认安装包打开结果，请重试。' })
        return false
      } finally {
        set({ manualInstallerBusy: false })
      }
    },
  }
})

/** Empty unless ending these terminals is all that stands between the user and the install. */
export function endableTerminalIds(preparation: UpdateInstallPreparation | null): string[] {
  const blocked = preparation?.impacts.filter((impact) => impact.severity === 'blocked') ?? []
  return blocked.every((impact) => impact.terminal?.canEnd)
    ? blocked.map((impact) => impact.terminal!.sessionId)
    : []
}
