import { create } from 'zustand'
import {
  LOCAL_HOST_ID,
  type HostProbeResult,
  type HostsSnapshot,
  type SshHost,
} from '@shared/hosts'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import type { PairedDevice } from '@shared/ipc/studio-pairing'
import type { MachineProbeState } from '../codexhost-workspace/codexhost-workspace-picker-model'

const SELECTED_KEY = 'cclink.hosts.selected.v1'

export type HostDialog =
  | {
      kind: 'add'
      transferSide?: 'left' | 'right'
      name?: string
      address?: string
      connect?: boolean
      links?: SshHost['links']
    }
  | { kind: 'edit'; id: string }
  | { kind: 'import' }
  | { kind: 'confirm-ai'; id: string }
  | { kind: 'setup-passwordless'; id: string }
  | { kind: 'connect-android'; tab?: 'wifi' | 'usb' }
  | { kind: 'reconnect-android'; knownId: string }
  | {
      kind: 'edit-android'
      serial: string
      knownId?: string
      name: string
      address: string
      note: string
    }
  | {
      kind: 'confirm-switch-android'
      serial: string
      name: string
      openMirror: boolean
      currentName: string
    }

/** What CodexHost and LAN sharing report while the hosts page is open. Never edited here. */
export interface HostCollabView {
  machines: CodexHostMachine[]
  probes: Record<string, MachineProbeState>
  shares: PairedDevice[]
  error: string | null
}

interface HostsState {
  /** Disposable projection of the main-process HostService. */
  snapshot: HostsSnapshot | null
  error: string | null
  selectedId: string
  probes: Record<string, 'probing' | HostProbeResult>
  collab: HostCollabView
  /** Bumped to read the CodexHost and LAN sharing lists again. */
  collabRevision: number
  dialog: HostDialog | null
}

function readSelected(): string {
  try {
    return localStorage.getItem(SELECTED_KEY) || LOCAL_HOST_ID
  } catch {
    return LOCAL_HOST_ID
  }
}

export const useHostsStore = create<HostsState>(() => ({
  snapshot: null,
  error: null,
  selectedId: readSelected(),
  probes: {},
  collab: { machines: [], probes: {}, shares: [], error: null },
  collabRevision: 0,
  dialog: null,
}))

export function setSelectedHost(id: string): void {
  if (useHostsStore.getState().selectedId === id) return
  useHostsStore.setState({ selectedId: id })
  try {
    localStorage.setItem(SELECTED_KEY, id)
  } catch {
    /* The selection just won't survive a restart. */
  }
}

export function openHostDialog(dialog: HostDialog | null): void {
  useHostsStore.setState({ dialog })
}

/** Electron prefixes errors from main with the channel name. */
export function hostErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

let loading = 0
export async function loadHosts(): Promise<void> {
  const request = ++loading
  try {
    const snapshot = await window.cclinkStudio.hosts.list()
    if (request === loading) useHostsStore.setState({ snapshot, error: null })
  } catch (error) {
    if (request === loading) useHostsStore.setState({ error: hostErrorText(error) })
  }
}

const probing = new Set<string>()
export async function probeHost(id: string): Promise<HostProbeResult | null> {
  if (probing.has(id)) return null
  probing.add(id)
  const put = (value: 'probing' | HostProbeResult) =>
    useHostsStore.setState((state) => ({ probes: { ...state.probes, [id]: value } }))
  // Keep the previous result on screen during a background refresh.
  if (!useHostsStore.getState().probes[id]) put('probing')
  let result: HostProbeResult
  try {
    result = await window.cclinkStudio.hosts.probe({ id })
  } catch (error) {
    result = { reachable: false, message: hostErrorText(error), checkedAt: Date.now() }
  }
  probing.delete(id)
  put(result)
  return result
}

export function probeAllHosts(): void {
  for (const host of useHostsStore.getState().snapshot?.hosts ?? []) void probeHost(host.id)
}
