import { isAutomaticInstallPhase } from '@shared/update'
import { create } from 'zustand'
import type { UpdateCommandResult, UpdateSnapshot, UpdateInstallPreparation } from '@shared/update'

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
  installPreparation: UpdateInstallPreparation | null
  installBusy: boolean
  installAndRestart: () => Promise<void>
  /** Ends exactly the terminals listed in the panel, then installs without asking again. */
  endTerminalsAndInstall: () => Promise<void>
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
  openManualInstaller: () => Promise<boolean>
}

export const useUpdateStore = create<UpdateState>((set, get) => {
  const apply = (result: UpdateCommandResult): UpdateCommandResult => {
    set({ snapshot: result.snapshot })
    return result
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
      set((state) => ({
        snapshot,
        hydrated: true,
        panelOpen: isAutomaticInstallPhase(snapshot.phase)
          ? false
          : state.panelOpen || (isAutomaticInstallPhase(state.snapshot.phase) && !!snapshot.error),
      })),
    openPanel: () => {
      if (!get().installBusy && !isAutomaticInstallPhase(get().snapshot.phase))
        set({ panelOpen: true, manualInstallerError: null })
    },
    closePanel: () => {
      if (!get().installBusy && !isAutomaticInstallPhase(get().snapshot.phase)) {
        const hadConfirmation = Boolean(get().installPreparation?.confirmationToken)
        set({ panelOpen: false, manualInstallerError: null, installPreparation: null })
        if (hadConfirmation) void window.cclinkStudio.update.defer().catch(() => undefined)
      }
    },
    endTerminalsAndInstall: async () => {
      const { installPreparation, installBusy, manualInstallerBusy } = get()
      const sessionIds = endableTerminalIds(installPreparation)
      if (!installPreparation || sessionIds.length === 0 || installBusy || manualInstallerBusy)
        return
      set({ installBusy: true, manualInstallerError: null })
      try {
        for (const sessionId of sessionIds) {
          const result = await window.cclinkStudio.terminal.terminatePty(sessionId)
          if (!result.success) throw new Error(result.error)
        }
        const preparation = await window.cclinkStudio.update.prepareInstall()
        set({ snapshot: preparation.snapshot, installPreparation: preparation })
        if (!preparation.ok || preparation.impacts.length > 0) return
      } catch {
        set({ manualInstallerError: '有终端没能结束，请点“查看”处理后重试' })
        return
      } finally {
        set({ installBusy: false })
      }
      await get().installAndRestart()
    },
    installAndRestart: async () => {
      const { snapshot, installBusy, manualInstallerBusy, installPreparation } = get()
      if (
        snapshot.phase !== 'readyToInstall' ||
        !snapshot.canInstallAutomatically ||
        installBusy ||
        manualInstallerBusy
      )
        return
      set({
        panelOpen: false,
        installBusy: true,
        installPreparation: null,
        manualInstallerError: null,
      })
      try {
        let token =
          installPreparation?.snapshot.operationId === snapshot.operationId
            ? installPreparation?.confirmationToken
            : null
        if (!token) {
          const preparation = await window.cclinkStudio.update.prepareInstall()
          if (!preparation.ok || preparation.impacts.length > 0) {
            set({
              panelOpen: true,
              snapshot: preparation.snapshot,
              installPreparation: preparation,
            })
            return
          }
          token = preparation.confirmationToken
        }
        if (!token) {
          set({ panelOpen: true, manualInstallerError: '安装检查未获得确认，请重试' })
          return
        }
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
        set({ panelOpen: true, manualInstallerError: '安装请求失败，请稍后重试' })
      } finally {
        set({ installBusy: false })
      }
    },
    hydrate: async () => {
      const previous = get().snapshot
      const snapshot = await window.cclinkStudio.update.getSnapshot()
      if (get().snapshot !== previous) return
      get().setSnapshot(snapshot)
      if (snapshot.phase === 'readyToInstall' && snapshot.error?.code === 'install_failed')
        get().openPanel()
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
    openManualInstaller: async () => {
      set({ manualInstallerBusy: true, manualInstallerError: null })
      try {
        const result = await window.cclinkStudio.update.openManualInstaller()
        set({
          snapshot: result.snapshot,
          manualInstallerError:
            result.snapshot.phase === 'readyToInstall' ? (result.error?.userMessage ?? null) : null,
        })
        return result.ok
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
