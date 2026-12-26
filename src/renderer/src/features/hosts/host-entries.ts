import { useMemo } from 'react'
import { LOCAL_HOST_ID, type CodexHostPolicy, type SshHost } from '@shared/hosts'
import type { CclinkServer } from '@shared/cclink'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import type { PairedDevice } from '@shared/ipc/studio-pairing'
import {
  workspaceRefKey,
  type LocalWorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import type {
  AndroidTransport,
  KnownAndroidDevice,
  PhysicalDevice,
} from '@shared/ipc/android'
import { useAndroidStore } from '../../stores/android-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import {
  describeProbePill,
  type MachineProbeState,
} from '../codexhost-workspace/codexhost-workspace-picker-model'
import { useHostsStore } from './hosts-store'

export type HostStatus = 'online' | 'offline' | 'checking' | 'unauthorized' | 'unknown'

export interface HostAndroidEntry {
  serial: string
  transport: AndroidTransport
  state: 'device' | 'unauthorized' | 'offline'
  active: boolean
  model?: string
  androidVersion?: string
  known?: KnownAndroidDevice
}

/** One row of the hosts page. Every field is derived; the owners keep the facts. */
export interface HostEntry {
  id: string
  name: string
  local: boolean
  subtitle: string
  status: HostStatus
  statusText: string
  ssh?: SshHost
  codexhost?: { machine: CodexHostMachine; probe?: MachineProbeState; policy: CodexHostPolicy }
  cclink?: { server: CclinkServer; stale: boolean }
  share?: PairedDevice
  android?: HostAndroidEntry
}

type Status = Pick<HostEntry, 'status' | 'statusText'>

interface Sources {
  hosts: SshHost[]
  codexHostPolicies?: Record<string, CodexHostPolicy>
  probes: ReturnType<typeof useHostsStore.getState>['probes']
  machines: CodexHostMachine[]
  machineProbes: Record<string, MachineProbeState>
  servers: CclinkServer[]
  serversStale: boolean
  shares: PairedDevice[]
  androidDevices?: PhysicalDevice[]
  knownAndroidDevices?: KnownAndroidDevice[]
  activeAndroidSerial?: string | null
  adbAvailable?: boolean | null
}

function sshStatus(probe: Sources['probes'][string] | undefined): Status {
  if (!probe) return { status: 'unknown', statusText: '未检测' }
  if (probe === 'probing') return { status: 'checking', statusText: '检测中' }
  if (!probe.reachable) return { status: 'offline', statusText: '离线 · ' + probe.message }
  return {
    status: 'online',
    statusText: probe.latencyMs === undefined ? '在线' : `在线 · ${probe.latencyMs} ms`,
  }
}

function machineStatus(probe: MachineProbeState | undefined): Status {
  if (!probe) return { status: 'unknown', statusText: '未检测' }
  if (probe.kind === 'probing') return { status: 'checking', statusText: '检测中' }
  const statusText = describeProbePill(probe).label.replace(/^\S\s/, '')
  return { status: probe.kind === 'online' ? 'online' : 'offline', statusText }
}

function serverStatus(server: CclinkServer, stale: boolean): Status {
  if (stale) return { status: 'unknown', statusText: '待核实' }
  if (server.status === 'connecting') return { status: 'checking', statusText: '连接中' }
  return server.status === 'online'
    ? { status: 'online', statusText: '在线' }
    : { status: 'offline', statusText: '离线' }
}

function inferTransport(serial: string, transport?: AndroidTransport): AndroidTransport {
  if (transport) return transport
  if (serial.includes('._adb-tls-connect._tcp')) return 'wifi'
  if (/^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+):\d{1,5}$/u.test(serial)) return 'wifi'
  return 'usb'
}

export function isAndroidHostId(id: string): boolean {
  return id.startsWith('android:') || id.startsWith('android-known:')
}

export function androidSerialFromHostId(id: string): string | null {
  return id.startsWith('android:') ? id.slice('android:'.length) : null
}

export function sshTarget(host: SshHost): string {
  return `${host.user ? host.user + '@' : ''}${host.address}:${host.port}`
}

export function buildHostEntries(sources: Sources): HostEntry[] {
  const machines = new Map(sources.machines.map((item) => [item.id, item]))
  const servers = new Map(sources.servers.map((item) => [item.id, item]))
  const policyOf = (machineId: string, linked?: SshHost): CodexHostPolicy => {
    const stored = sources.codexHostPolicies?.[machineId]
    return {
      // This computer's own CodexHost is never a cross-host target, whatever was saved.
      allowAi: Boolean(
        stored?.allowAi &&
        sources.machines.find((item) => item.id === machineId)?.originKind !== 'loopback',
      ),
      production: Boolean(stored?.production || linked?.production),
      ...(stored?.note ? { note: stored.note } : linked?.note ? { note: linked.note } : {}),
    }
  }
  const entries: HostEntry[] = sources.hosts.map((host) => {
    const machine = host.links.codexhost ? machines.get(host.links.codexhost) : undefined
    const server = host.links.cclink ? servers.get(host.links.cclink) : undefined
    // A linked device is shown on its SSH host instead of a second row.
    if (machine) machines.delete(machine.id)
    if (server) servers.delete(server.id)
    return {
      id: host.id,
      name: host.name,
      local: false,
      subtitle: sshTarget(host),
      ...sshStatus(sources.probes[host.id]),
      ssh: host,
      ...(machine
        ? {
            codexhost: {
              machine,
              probe: sources.machineProbes[machine.id],
              policy: policyOf(machine.id, host),
            },
          }
        : undefined),
      ...(server ? { cclink: { server, stale: sources.serversStale } } : undefined),
    }
  })
  for (const machine of machines.values()) {
    const probe = sources.machineProbes[machine.id]
    entries.push({
      id: 'codexhost:' + machine.id,
      name: machine.name,
      local: false,
      subtitle: probe?.kind === 'online' ? probe.data.hostname : 'CodexHost 远程协作',
      ...machineStatus(probe),
      codexhost: { machine, probe, policy: policyOf(machine.id) },
    })
  }
  for (const server of servers.values())
    entries.push({
      id: 'cclink:' + server.id,
      name: server.name,
      local: false,
      subtitle: [server.hostname, server.os].filter(Boolean).join(' · ') || 'CCLink 远程设备',
      ...serverStatus(server, sources.serversStale),
      cclink: { server, stale: sources.serversStale },
    })
  for (const share of sources.shares)
    entries.push({
      id: 'share:' + share.id,
      name: share.name,
      local: false,
      subtitle: '局域网目录共享',
      status: share.online ? 'online' : 'offline',
      statusText: share.online ? '在线' : '离线',
      share,
    })

  // Android 设备只读投影：实时在线/待授权/离线设备 + 已记忆但当前未连上的 Wi-Fi 设备
  const knownByAddress = new Map(
    (sources.knownAndroidDevices ?? []).map((item) => [item.address, item]),
  )
  const seenAddresses = new Set<string>()
  const adbReady = sources.adbAvailable !== false
  for (const device of sources.androidDevices ?? []) {
    if (device.isEmulator) continue
    const transport = inferTransport(device.serial, device.transport)
    const known = knownByAddress.get(device.serial)
    if (known) seenAddresses.add(known.address)
    const state =
      device.state === 'device'
        ? 'device'
        : device.state === 'unauthorized'
          ? 'unauthorized'
          : 'offline'
    const status: HostStatus = !adbReady
      ? 'offline'
      : state === 'device'
        ? 'online'
        : state === 'unauthorized'
          ? 'unauthorized'
          : 'offline'
    const statusText = !adbReady
      ? 'adb 不可用'
      : state === 'device'
        ? transport === 'wifi'
          ? '在线 · Wi-Fi'
          : '在线 · USB'
        : state === 'unauthorized'
          ? '待授权 · USB'
          : '离线'
    const fallbackName =
      device.model?.trim() ||
      (state === 'unauthorized' ? `Android 设备（待授权）` : device.serial)
    entries.push({
      id: 'android:' + device.serial,
      name: known?.name || fallbackName,
      local: false,
      subtitle: `${transport === 'wifi' ? 'Wi-Fi' : 'USB'} · ${device.serial}`,
      status,
      statusText,
      android: {
        serial: device.serial,
        transport,
        state,
        active: Boolean(
          adbReady && state === 'device' && sources.activeAndroidSerial === device.serial,
        ),
        ...(device.model || known?.model ? { model: device.model || known?.model } : {}),
        ...(device.androidVersion || known?.androidVersion
          ? { androidVersion: device.androidVersion || known?.androidVersion }
          : {}),
        ...(known ? { known } : {}),
      },
    })
  }
  for (const known of sources.knownAndroidDevices ?? []) {
    if (seenAddresses.has(known.address)) continue
    entries.push({
      id: 'android-known:' + known.id,
      name: known.name,
      local: false,
      subtitle: `Wi-Fi · ${known.address}`,
      status: 'offline',
      statusText: adbReady ? '离线 · 已记忆' : 'adb 不可用',
      android: {
        serial: known.address,
        transport: 'wifi',
        state: 'offline',
        active: false,
        ...(known.model ? { model: known.model } : {}),
        ...(known.androidVersion ? { androidVersion: known.androidVersion } : {}),
        known,
      },
    })
  }

  entries.push({
    id: LOCAL_HOST_ID,
    name: '本机',
    local: true,
    subtitle: '这台电脑',
    status: 'online',
    statusText: '在线',
  })
  return entries
}

export type HostFilter = 'all' | 'ssh' | 'collab' | 'android' | 'online'

export function filterHostEntries(
  entries: HostEntry[],
  filter: HostFilter,
  query: string,
): HostEntry[] {
  const text = query.trim().toLowerCase()
  return entries.filter((entry) => {
    if (filter === 'ssh' && !entry.ssh) return false
    if (filter === 'collab' && !entry.codexhost && !entry.cclink && !entry.share) return false
    if (filter === 'android' && !entry.android) return false
    if (filter === 'online' && entry.status !== 'online') return false
    return (
      !text ||
      [
        entry.name,
        entry.subtitle,
        entry.ssh?.alias,
        entry.ssh?.note,
        entry.android?.serial,
        entry.android?.model,
        entry.android?.known?.note,
      ].some((value) => value?.toLowerCase().includes(text))
    )
  })
}

export function useHostEntries(): HostEntry[] {
  const hosts = useHostsStore((s) => s.snapshot?.hosts)
  const codexHostPolicies = useHostsStore((s) => s.snapshot?.codexHostPolicies)
  const probes = useHostsStore((s) => s.probes)
  const collab = useHostsStore((s) => s.collab)
  const servers = useCclinkStore((s) => s.servers)
  const serversStale = useCclinkStore((s) => s.serversStale)
  const androidDevices = useAndroidStore((s) => s.physicalDevices)
  const knownAndroidDevices = useAndroidStore((s) => s.knownDevices)
  const activeAndroidSerial = useAndroidStore((s) => s.activeSerial)
  const adbAvailable = useAndroidStore((s) => s.adbAvailable)
  return useMemo(
    () =>
      buildHostEntries({
        hosts: hosts ?? [],
        codexHostPolicies,
        probes,
        machines: collab.machines,
        machineProbes: collab.probes,
        shares: collab.shares,
        servers,
        serversStale,
        androidDevices,
        knownAndroidDevices,
        activeAndroidSerial,
        adbAvailable,
      }),
    [
      hosts,
      codexHostPolicies,
      probes,
      collab,
      servers,
      serversStale,
      androidDevices,
      knownAndroidDevices,
      activeAndroidSerial,
      adbAvailable,
    ],
  )
}

export function useSelectedHostEntry(): HostEntry | undefined {
  const entries = useHostEntries()
  const id = useHostsStore((s) => s.selectedId)
  return entries.find((entry) => entry.id === id)
}

export interface HostProject {
  ref: LocalWorkspaceRef | RemoteWorkspaceRef
  name: string
  path: string
  open: boolean
}

/** Projects already known to Studio: open first, then recently used ones. */
export function useHostProjects(entry: HostEntry): HostProject[] {
  const open = useOpenProjectsStore((s) => s.openWorkspaceRefs)
  const recent = useOpenProjectsStore((s) => s.recentWorkspaceRefs)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const machineId = entry.codexhost?.machine.id
  const serverId = entry.cclink?.server.id
  return useMemo(() => {
    const seen = new Set<string>()
    const projects: HostProject[] = []
    for (const [refs, isOpen] of [
      [open, true],
      [recent, false],
    ] as const)
      for (const ref of refs) {
        const mine =
          ref.kind === 'local'
            ? entry.local && !isFixedSpacePath(spaces, ref.path)
            : ref.endpointId === (ref.transport === 'codexhost' ? machineId : serverId)
        const key = workspaceRefKey(ref)
        if (!mine || !key || seen.has(key)) continue
        seen.add(key)
        projects.push({
          ref,
          name: ref.path.split(/[\\/]/).filter(Boolean).at(-1) ?? ref.path,
          path: ref.path,
          open: isOpen,
        })
      }
    return projects
  }, [open, recent, spaces, entry.local, machineId, serverId])
}
