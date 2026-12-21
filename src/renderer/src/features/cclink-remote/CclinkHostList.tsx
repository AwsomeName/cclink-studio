import { useEffect, useState } from 'react'
import type { CclinkServer } from '@shared/cclink'
import { HostCard } from '../../components/settings/HostCard'
import type { Tone } from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores'
import { useWorkspaceOpenStore } from '../workspace-open/workspace-open-store'
import { useAgentHostStatus, useAgentHostStatusStore } from './cclink-agent-host-status'

const STATUS: Record<CclinkServer['status'], { label: string; tone: Tone }> = {
  online: { label: '在线', tone: 'ok' },
  connecting: { label: '连接中', tone: 'info' },
  offline: { label: '离线', tone: 'muted' },
}

/** Deleting a host is a cloud fact; Studio has no verified call for it yet (see the review doc). */
const REMOVE_UNAVAILABLE =
  '请在 CCLink 手机 App 中删除这台主机。Studio 内删除需等业务云删除接口核实后提供。'
const RENAME_UNAVAILABLE = 'CCLink 主机名称由这台主机上报，Studio 暂不支持改名。'

export function idSuffix(id: string): string {
  return '…' + id.slice(-4)
}

export function lastSeenText(lastSeen: number, now = Date.now()): string | null {
  if (!lastSeen || lastSeen > now + 60_000) return null
  const minutes = Math.floor((now - lastSeen) / 60_000)
  if (minutes < 1) return '最后在线 刚刚'
  if (minutes < 60) return `最后在线 ${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `最后在线 ${hours} 小时前`
  return `最后在线 ${Math.floor(hours / 24)} 天前`
}

/** Names that appear on more than one host; those cards show their id suffix as a tag. */
export function duplicateNames(servers: CclinkServer[]): Set<string> {
  const seen = new Map<string, number>()
  for (const server of servers) seen.set(server.name, (seen.get(server.name) ?? 0) + 1)
  return new Set([...seen].filter(([, count]) => count > 1).map(([name]) => name))
}

/**
 * 设置 → 远程设备与主机 → CCLink: the hosts this account can control, as shared host cards.
 * The list and presence stay with the CCLink service; “这台电脑” comes from the local Agent's id.
 */
export function CclinkHostList(): React.ReactElement {
  const servers = useCclinkStore((state) => state.servers)
  const realtimeOnline = useCclinkStore((state) => state.realtime.state === 'online')
  const agentHost = useAgentHostStatus()
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    if (agentHost?.version && !agentHost.agentId) void useAgentHostStatusStore.getState().identify()
  }, [agentHost?.version, agentHost?.agentId])

  const check = async (): Promise<void> => {
    setChecking(true)
    try {
      await Promise.all([
        useCclinkStore.getState().refreshServers(),
        useAgentHostStatusStore.getState().identify(true),
      ])
    } finally {
      setChecking(false)
    }
  }

  const thisId = agentHost?.agentId ?? null
  const duplicates = duplicateNames(servers)
  const remote = servers.filter((server) => server.id !== thisId)
  const local = servers.find((server) => server.id === thisId) ?? null

  const card = (server: CclinkServer, thisMachine: boolean): React.ReactElement => {
    const duplicate = duplicates.has(server.name)
    const seen = server.status === 'offline' ? lastSeenText(server.lastSeen) : null
    const tags = [
      thisMachine
        ? { label: '这台电脑', className: 'cs-source-local' }
        : { label: 'CCLink', className: 'cs-source-codexhost' },
    ]
    if (duplicate) tags.push({ label: `同名 · ID ${idSuffix(server.id)}`, className: '' })
    const status = STATUS[server.status]
    return (
      <HostCard
        key={server.id}
        name={server.name}
        tags={tags}
        status={seen ? { ...status, label: `${status.label} · ${seen}` } : status}
        summary={[
          server.hostname !== server.name ? `主机名　${server.hostname}` : '',
          server.os ? `系统　${server.os}` : '',
          `ID　${idSuffix(server.id)}`,
        ]
          .filter(Boolean)
          .join('　·　')}
        open={{
          disabled: thisMachine || server.status !== 'online' || !realtimeOnline,
          title: thisMachine
            ? '这是这台电脑，本地项目请直接在工作区打开'
            : server.status !== 'online'
              ? '主机离线，上线后才能打开远程项目'
              : undefined,
          onOpen: () => {
            useAppPageStore.getState().showWorkbench()
            useWorkspaceOpenStore.getState().showRemote(server.id)
          },
        }}
        busy={checking}
        onCheck={() => void check()}
        rename={{ unavailable: RENAME_UNAVAILABLE }}
        remove={{ unavailable: REMOVE_UNAVAILABLE }}
      />
    )
  }

  return (
    <div className="compute-slots cc-host-list">
      {duplicates.size > 0 && (
        <p className="cs-banner" role="status">
          发现同名主机：{[...duplicates].join('、')}。请按 ID 尾码和最后在线时间核对，
          不再使用的旧记录请在 CCLink 手机 App 中删除。
        </p>
      )}
      {remote.map((server) => card(server, false))}
      {servers.length === 0 && <p className="cs-muted">暂无已配对主机</p>}
      {local && (
        <>
          <div className="cs-muted cs-small cc-host-list-local">
            这台电脑 · 由本机 CCLink Agent 识别，不是可以连接的其他电脑
          </div>
          {card(local, true)}
        </>
      )}
    </div>
  )
}
