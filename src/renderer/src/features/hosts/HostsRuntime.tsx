import { memo, useEffect, useLayoutEffect, useMemo } from 'react'
import { hostIdFromScope, hostScope, linkedHostKeys, LOCAL_HOST_ID } from '@shared/hosts'
import { workspaceRefKey } from '@shared/workspace-ref'
import { belongsToWorkspace, currentTabWorkspace, useTabStore } from '../../stores/tab-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAndroidStore } from '../../stores/android-store'
import { refreshAndroidHostsSnapshot } from '../android/android-device-controller'
import { watchCclinkHosts } from '../cclink-remote/remote-recovery'
import { useCodexHostMachineProbes } from '../codexhost-workspace/use-codexhost-machine-probes'
import { isHostsWorkspace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { AddEditSshHostDialog } from './AddEditSshHostDialog'
import {
  ConnectAndroidDialog,
  EditAndroidDialog,
  ReconnectAndroidDialog,
  SwitchAndroidConfirmDialog,
} from './ConnectAndroidDialog'
import { HostAiConfirmDialog } from './HostAiConfirmDialog'
import { ImportSshConfigDialog } from './ImportSshConfigDialog'
import { SetupPasswordlessDialog } from './SetupPasswordlessDialog'
import { useHostEntries, type HostEntry } from './host-entries'
import { restoreHostTerminals } from './host-terminals'
import {
  loadHosts,
  openHostDialog,
  probeAllHosts,
  probeHost,
  setSelectedHost,
  useHostsStore,
} from './hosts-store'
import { TRANSFER_SCOPE_ID, TRANSFER_TITLE, hostTabTitle, selectHost } from './navigation'

const PROBE_INTERVAL_MS = 60_000

export function useInHosts(): boolean {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  return useFixedSpacesStore((s) => isHostsWorkspace(ref, s.spaces))
}

/** Lives while the hosts workspace is active: Tab scope, status refresh, focus and dialogs. */
export function HostsRuntime(): React.ReactElement | null {
  return useInHosts() ? <ActiveHosts /> : null
}

function ActiveHosts(): React.ReactElement {
  const entries = useHostEntries()
  const selectedId = useHostsStore((s) => s.selectedId)
  const selected = entries.find((entry) => entry.id === selectedId)
  const loaded = useHostsStore((s) => s.snapshot !== null)
  const revision = useHostsStore((s) => s.collabRevision)
  const dialog = useHostsStore((s) => s.dialog)
  const ids = useHostsStore((s) => s.snapshot?.hosts.map((host) => host.id).join(' ') ?? '')
  const remoteHostsSyncRev = useSettingsStore(
    (s) => s.fileSyncCounters['remote-and-hosts.json'] ?? 0,
  )
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const hosts = useHostsStore((s) => s.snapshot?.hosts)
  useLayoutEffect(() => {
    for (const host of hosts ?? []) {
      useTabStore.getState().mergeHostScopes(host)
      const selected = useHostsStore.getState().selectedId
      if (linkedHostKeys(host.links).includes(selected)) selectHost(host.id, host.name)
    }
  }, [hosts])
  useHostTabScope(selected, selectedId)

  useEffect(() => {
    if (remoteHostsSyncRev > 0) void loadHosts()
  }, [remoteHostsSyncRev])

  useEffect(() => {
    void loadHosts()
    const stopUsage = window.cclinkStudio.hosts.onUsageChanged(() => void loadHosts())
    const stopWatching = watchCclinkHosts()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') probeAllHosts()
    }, PROBE_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      stopUsage()
      stopWatching()
      openHostDialog(null)
    }
  }, [])

  // New and returning hosts are checked once; the timer keeps the rest current.
  useEffect(() => {
    for (const id of ids.split(' ').filter(Boolean)) void probeHost(id)
  }, [ids])

  const androidIds = useAndroidStore((s) =>
    s.physicalDevices
      .filter((item) => item.state === 'device')
      .map((item) => item.serial)
      .join(' '),
  )

  useEffect(() => {
    if (!loaded) return
    const names = Object.fromEntries(
      (useHostsStore.getState().snapshot?.hosts ?? []).map((host) => [host.id, host.name]),
    )
    const androidState = useAndroidStore.getState()
    const knownByAddr = new Map(androidState.knownDevices.map((item) => [item.address, item]))
    for (const device of androidState.physicalDevices) {
      if (device.state !== 'device') continue
      names['android:' + device.serial] =
        knownByAddr.get(device.serial)?.name || device.model || device.serial
    }
    void restoreHostTerminals(ref, { ...names, [LOCAL_HOST_ID]: '本机' }).catch((error) =>
      console.warn('[Hosts] 终端标签恢复失败:', error),
    )
  }, [loaded, ref, androidIds])

  // An unlisted SSH host was removed. Remote devices may only be loading, so keep those selected.
  useEffect(() => {
    if (loaded && !selected && !selectedId.includes(':')) setSelectedHost(LOCAL_HOST_ID)
  }, [loaded, selected, selectedId])

  useEffect(() => {
    if (ref.kind !== 'local') return
    void window.cclinkStudio.hosts
      .focus(
        selectedId === TRANSFER_SCOPE_ID ? null : { hostId: selectedId, workspacePath: ref.path },
      )
      .catch((error) => console.warn('[Hosts] 当前主机未同步给对话:', error))
  }, [ref, selectedId])
  useEffect(() => () => void window.cclinkStudio.hosts.focus(null).catch(() => {}), [])

  return (
    <>
      <CodexHostSource key={'codexhost' + revision} />
      <ShareSource key={'share' + revision} />
      <AndroidSource key={'android' + revision} />
      {dialog?.kind === 'add' && <AddEditSshHostDialog {...dialog} />}
      {dialog?.kind === 'edit' && <AddEditSshHostDialog key={dialog.id} id={dialog.id} />}
      {dialog?.kind === 'import' && <ImportSshConfigDialog />}
      {dialog?.kind === 'confirm-ai' && <HostAiConfirmDialog id={dialog.id} />}
      {dialog?.kind === 'setup-passwordless' && (
        <SetupPasswordlessDialog key={dialog.id} id={dialog.id} />
      )}
      {dialog?.kind === 'connect-android' && <ConnectAndroidDialog initialTab={dialog.tab} />}
      {dialog?.kind === 'reconnect-android' && (
        <ReconnectAndroidDialog key={dialog.knownId} knownId={dialog.knownId} />
      )}
      {dialog?.kind === 'edit-android' && (
        <EditAndroidDialog
          key={dialog.knownId ?? dialog.serial}
          serial={dialog.serial}
          knownId={dialog.knownId}
          name={dialog.name}
          address={dialog.address}
          note={dialog.note}
        />
      )}
      {dialog?.kind === 'confirm-switch-android' && (
        <SwitchAndroidConfirmDialog
          serial={dialog.serial}
          name={dialog.name}
          openMirror={dialog.openMirror}
          currentName={dialog.currentName}
        />
      )}
    </>
  )
}

/** Restoring a workspace clears the Tab scope, so put the selected host back whenever that happens. */
function useHostTabScope(selected: HostEntry | undefined, selectedId: string): void {
  const title =
    selectedId === TRANSFER_SCOPE_ID ? TRANSFER_TITLE : hostTabTitle(selected?.name ?? '主机')
  useLayoutEffect(() => {
    const reconcile = (): void => {
      // Hydration publishes before the old HostsRuntime unmounts. Never restore a
      // host scope over the incoming project's selection or undo its parking.
      if (!isHostsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef)) return
      const { tabs, tabScope, selectScope, openTab } = useTabStore.getState()
      const shown = hostIdFromScope(tabScope)
      if (shown === undefined) return selectScope(hostScope(selectedId), title)
      if (shown !== selectedId) return setSelectedHost(shown)
      const key = workspaceRefKey(currentTabWorkspace())
      const home = tabs.find(
        (tab) => tab.type === 'workspace-home' && belongsToWorkspace(tab, key, tabScope),
      )
      if (!home) openTab({ type: 'workspace-home', title, icon: '⌂' })
    }
    reconcile()
    return useTabStore.subscribe((state, previous) => {
      if (state.tabScope !== previous.tabScope) reconcile()
    })
  }, [selectedId, title])
  useLayoutEffect(() => {
    const { tabs, updateTabTitle } = useTabStore.getState()
    const home = tabs.find(
      (tab) => tab.type === 'workspace-home' && tab.tabScope === hostScope(selectedId),
    )
    if (home && home.title !== title) updateTabTitle(home.id, title)
  }, [selectedId, title])
  useLayoutEffect(
    () => () => {
      if (hostIdFromScope(useTabStore.getState().tabScope) !== undefined)
        useTabStore.getState().selectScope(undefined)
    },
    [],
  )
}

/** Memoized on purpose: it writes to the store its parent reads. */
const CodexHostSource = memo(function CodexHostSource() {
  const { machines, listError, probes } = useCodexHostMachineProbes()
  // The hook returns a new object on every render.
  const signature = JSON.stringify(probes)
  const stable = useMemo(() => probes, [signature])
  useEffect(() => {
    if (!machines) return
    useHostsStore.setState((state) => ({
      collab: { ...state.collab, machines, probes: stable, error: listError },
    }))
  }, [machines, stable, listError])
  return null
})

const ShareSource = memo(function ShareSource() {
  useEffect(() => {
    let alive = true
    const read = async (): Promise<void> => {
      try {
        const { state } = await window.cclinkStudio.studioPairing({ action: 'status' })
        if (!alive) return
        const shares = state.devices
        useHostsStore.setState((current) =>
          JSON.stringify(current.collab.shares) === JSON.stringify(shares)
            ? current
            : { collab: { ...current.collab, shares } },
        )
      } catch {
        // LAN sharing is optional; the other hosts stay usable without it.
      }
    }
    void read()
    const timer = setInterval(() => void read(), 10_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  return null
})

const ANDROID_POLL_INTERVAL_MS = 10_000

const AndroidSource = memo(function AndroidSource() {
  useEffect(() => {
    let alive = true
    const read = async (): Promise<void> => {
      try {
        if (!alive) return
        await refreshAndroidHostsSnapshot()
      } catch {
        // adb 不可用时静默降级，不阻断主机页其他主机。
      }
    }
    void read()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void read()
    }, ANDROID_POLL_INTERVAL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  return null
})
