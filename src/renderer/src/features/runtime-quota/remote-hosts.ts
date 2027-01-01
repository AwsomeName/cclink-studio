import { useEffect, useState } from 'react'
import type { ComputeSlotNode, ComputeSlotRuntime } from '@shared/compute-slots'
import type { PairedDevice } from '@shared/ipc/studio-pairing'
import {
  formatRelative,
  NODE_STATUS,
} from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useAgentHostStatusStore } from '../cclink-remote/cclink-agent-host-status'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { hostConnection, useHostConnections } from '../codexhost-workspace/host-connection'
import { isWindowStale, needsRemoteRepair, subscriptionRuntimes } from './quota-view'
import { useRuntimeQuotaStore } from './runtime-quota-store'

export interface RemoteHostView {
  id: string
  name: string
  short: string
  source: 'CodexHost' | 'CCLink' | '局域网'
  status:
    | 'online'
    | 'offline'
    | 'reconnecting'
    | 'auth'
    | 'limited'
    | 'unchecked'
    | 'checked'
    | 'checking'
    | 'network'
  label: string
  detail: string
  checked: string
  high: boolean
  route?: string
  quotaFailed: boolean
  stale: boolean
  busy: boolean
  runtimes: ComputeSlotRuntime[]
  action: string
  manage?: boolean
  disabled: boolean
  run: () => void
  canRefresh: boolean
}

/** CCLink is observed every 15 s; older lists no longer prove that a host is online. */
const CCLINK_LIST_FRESH_MS = 60_000

export function isCclinkListStale(
  state: {
    session: { offline?: boolean }
    realtime: { state: string }
    serversStale: boolean
    serversCheckedAt: number | null
  },
  now: number,
): boolean {
  const checkedAt = state.serversCheckedAt
  return (
    !!state.session.offline ||
    state.serversStale ||
    state.realtime.state !== 'online' ||
    checkedAt === null ||
    now - checkedAt > CCLINK_LIST_FRESH_MS
  )
}

/** A successful one-off probe taken before the latest disconnect no longer proves reachability. */
export function isProbeOutdated(node: ComputeSlotNode, interruptedAt: number): boolean {
  return node.online && (node.probedAt ?? 0) < interruptedAt
}

type Connection = ReturnType<typeof hostConnection>
function connectionStatus(
  node: ComputeSlotNode,
  live: Connection,
  busy: boolean,
  outdated: boolean,
): RemoteHostView['status'] {
  if (live) {
    if (live.localOffline) return 'network'
    if (live.blocked) return 'auth'
    if (live.limited) return 'limited'
    if (live.link === 'online' || live.link === 'offline' || live.link === 'reconnecting')
      return live.link
    return 'checking'
  }
  if (busy) return 'checking'
  if (needsRemoteRepair(node)) return 'auth'
  if (node.probedAt === null || outdated) return 'unchecked'
  return node.online ? 'checked' : 'offline'
}

export function quotaHost(
  node: ComputeSlotNode,
  live: Connection,
  now: number,
  interruptedAt: number,
  pending: boolean,
  error?: string,
): RemoteHostView {
  const busy = node.status === 'probing' || pending
  const outdated = !live && isProbeOutdated(node, interruptedAt)
  const status = connectionStatus(node, live, busy, outdated)
  const reachable = status === 'online' || status === 'checked'
  const runtimes = subscriptionRuntimes(node)
  const windows = runtimes
    .flatMap((r) => r.accounts.flatMap((a) => a.windows))
    .filter((w) => w.usedPercent !== null)
  const quotaFailed =
    !!error ||
    (reachable &&
      !busy &&
      ((!node.online && node.probedAt !== null) ||
        runtimes.some((r) => r.status === 'probe-failed') ||
        node.diagnostics.some(
          (d) => d.errorCode && (d.step === 'accounts' || d.step === 'codex-account'),
        )))
  const stale =
    !reachable ||
    !!error ||
    !node.online ||
    // Route verification proves reachability only; the quota itself may never have been read.
    node.observedAt === null ||
    node.observedAt < interruptedAt ||
    (windows.length > 0 && windows.every((w) => isWindowStale(w, now)))
  const high = !stale && windows.some((w) => (w.usedPercent ?? 0) >= 90 && !isWindowStale(w, now))
  const manage = status === 'auth' && !busy
  const disabled =
    !busy &&
    (status === 'network' ||
      status === 'limited' ||
      status === 'checking' ||
      status === 'reconnecting')
  const action = busy
    ? '取消'
    : manage
      ? '管理连接'
      : disabled
        ? '等待恢复'
        : status === 'offline'
          ? live
            ? '原址重试'
            : '重新检查'
          : status === 'unchecked'
            ? '检查连接'
            : '刷新额度'
  const selected = node.addresses?.find((a) => a.status === 'selected')
  const route = selected
    ? selected.kind === 'lan'
      ? '局域网'
      : selected.kind === 'tailscale'
        ? 'Tailscale'
        : '公网'
    : undefined
  const label =
    live?.label ??
    (status === 'checked'
      ? '上次可达'
      : status === 'unchecked'
        ? outdated
          ? '待核实'
          : '待检查'
        : busy
          ? '检查中'
          : NODE_STATUS[node.status].label)
  return {
    id: node.nodeId,
    route,
    name: node.name,
    short: '',
    source: 'CodexHost',
    status,
    label,
    detail:
      live?.recovery ??
      error ??
      (status === 'auth'
        ? '请在设置中核对主机身份与登录链接。'
        : status === 'offline'
          ? live
            ? '连接中断，远端任务结果待核对。'
            : '上次检查未能连接到主机，请重新检查。'
          : quotaFailed
            ? !stale && windows.length
              ? '部分额度查询失败，标注“上次”的读数仅供参考。'
              : '额度查询失败，旧读数仅供参考。'
            : reachable && stale && windows.length
              ? '上次读数已失效，请刷新额度。'
              : outdated && status === 'unchecked'
                ? '连接曾中断，旧读数仅供参考，请手动检查。'
                : !live
                  ? '未建立持续连接，仅显示单次检查结果。'
                  : ''),
    checked: formatRelative(node.probedAt, now),
    high,
    quotaFailed,
    stale,
    busy,
    runtimes,
    action,
    disabled,
    manage,
    canRefresh: status === 'online',
    run: () => {
      if (disabled) return
      const store = useRuntimeQuotaStore.getState()
      if (busy) store.cancel(node.nodeId)
      else if (manage) useAppPageStore.getState().openSettings('codexhost')
      else void store.refreshNodes([node.nodeId])
    },
  }
}

function managedHost(
  source: 'CCLink' | '局域网',
  id: string,
  name: string,
  status: RemoteHostView['status'],
  label: string,
  checked: string,
): RemoteHostView {
  const cloud = source === 'CCLink'
  return {
    id: (cloud ? 'cclink:' : 'lan:') + id,
    name,
    short: '',
    source,
    status,
    label,
    checked,
    detail: cloud ? '在 CCLink 设置中管理配对主机。' : '仅共享局域网目录。',
    high: false,
    quotaFailed: false,
    stale: false,
    busy: false,
    runtimes: [],
    action: '管理连接',
    manage: true,
    disabled: false,
    canRefresh: false,
    run: () => useAppPageStore.getState().openSettings(cloud ? 'cclink' : 'studio-pairing'),
  }
}

export function shortNames(names: string[]) {
  const used = new Set<string>()
  return names.map((name) => {
    const base = Array.from(
      name
        .trim()
        .replace(/\s+Mac (?:mini|studio)$/i, '')
        .replace(/^Mac Studio$/i, 'Studio') || '主机',
    )
      .slice(0, 8)
      .join('')
    // Leave room for the distinguishing suffix even for long CJK host names.
    const compact = (text: string, limit: number) => {
      let result = ''
      for (const char of text) {
        limit -= /[一-龥ぁ-ヿ가-힣]/u.test(char) ? 2 : 1
        if (limit < 0) break
        result += char
      }
      return result
    }
    let short = compact(base, 9)
    for (let n = 2; used.has(short); n++) short = compact(base, 8 - String(n).length) + '·' + n
    used.add(short)
    return short
  })
}

// Local snapshot only. Changes to outbound LAN devices already invalidate their workspace links.
function useLanDevices() {
  const [devices, setDevices] = useState<PairedDevice[]>([])
  useEffect(() => {
    const api = window.cclinkStudio
    let request = 0
    const read = () => {
      const current = ++request
      void api
        .studioPairing({ action: 'status' })
        .then(({ state }) => {
          if (current === request) setDevices(state.devices.filter((d) => !d.incoming))
        })
        .catch(() => {
          if (current === request) setDevices([])
        })
    }
    const unsubscribe = api.onStudioPairingDevicesChanged(read)
    read()
    return () => {
      request++
      unsubscribe()
    }
  }, [])
  return devices
}

export function useRemoteHosts(now: number): RemoteHostView[] {
  const board = useRuntimeQuotaStore((s) => s.board)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const errors = useRuntimeQuotaStore((s) => s.nodeErrors)
  const connections = useHostConnections()
  const interruptions = useCodexHostSessionStore((s) => s.interruptedAt)
  const servers = useCclinkStore((s) => s.servers)
  const paired = useCclinkStore((s) => s.session.loggedIn && !s.session.accountOnly)
  const stale = useCclinkStore((s) => isCclinkListStale(s, now))
  const checkedAt = useCclinkStore((s) => s.serversCheckedAt)
  const thisId = useAgentHostStatusStore((s) => s.status?.agentId)
  const hasCloudHosts = paired && servers.length > 0
  // Read the local Agent's cached identity only. identify() would ping the cloud.
  useEffect(() => {
    if (hasCloudHosts && !thisId) void useAgentHostStatusStore.getState().refresh()
  }, [hasCloudHosts, thisId])
  const lan = useLanDevices()
  const hosts: RemoteHostView[] = []
  for (const node of board?.nodes ?? []) {
    if (node.thisMachine || node.source !== 'codexhost') continue
    const id = node.nodeId.slice('codexhost:'.length)
    hosts.push(
      quotaHost(
        node,
        hostConnection(id, connections, connections.openRemoteWorkspaceRefs),
        now,
        interruptions[id] ?? 0,
        busy.has(node.nodeId),
        errors.get(node.nodeId),
      ),
    )
  }
  if (paired)
    for (const server of servers) {
      if (server.id === thisId) continue
      const status = stale
        ? 'unchecked'
        : server.status === 'connecting'
          ? 'checking'
          : server.status
      hosts.push(
        managedHost(
          'CCLink',
          server.id,
          server.name,
          status,
          stale
            ? '待核实'
            : status === 'checking'
              ? '连接中'
              : status === 'online'
                ? '在线'
                : '离线',
          formatRelative(checkedAt, now),
        ),
      )
    }
  for (const device of lan)
    hosts.push(
      managedHost(
        '局域网',
        device.id,
        device.name,
        device.online ? 'online' : 'offline',
        device.online ? '已连接' : '未连接',
        '—',
      ),
    )
  const names = shortNames(hosts.map((h) => h.name))
  return hosts.map((host, i) => ({ ...host, short: names[i] }))
}
