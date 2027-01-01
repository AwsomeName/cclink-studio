import { forgetMachineDrafts } from '../agent-conversations/remote-conversation-snapshot'
import { watchCclinkHosts } from './remote-recovery'
import { useEffect, useState } from 'react'
import type { CclinkServer } from '@shared/cclink'
import { HostCard } from '../../components/settings/HostCard'
import { RemoveMachineDialog } from '../../components/settings/compute-slots/CodexHostConnectionDialog'
import type { Tone } from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores'
import { useWorkspaceOpenStore } from '../workspace-open/workspace-open-store'
import { useLocalAgentId, useAgentHostStatusStore } from './cclink-agent-host-status'

const STATUS: Record<CclinkServer['status'], { label: string; tone: Tone }> = {
  online: { label: '在线', tone: 'ok' },
  connecting: { label: '连接中', tone: 'info' },
  offline: { label: '离线', tone: 'muted' },
}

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
 * 设置 → CCLink → 我连接的主机: the hosts this account can control, as shared host cards.
 * The list and presence stay with the CCLink service; “这台电脑” comes from the local Agent's id.
 */
export function CclinkHostList(): React.ReactElement {
  useEffect(watchCclinkHosts, [])
  const stale = useCclinkStore((s) => s.serversStale)
  const lastCheck = useCclinkStore((s) => s.serversCheckedAt)
  const servers = useCclinkStore((state) => state.servers)
  const realtimeOnline = useCclinkStore((state) => state.realtime.state === 'online')
  const thisId = useLocalAgentId()
  const [checking, setChecking] = useState(false)
  const [removing, setRemoving] = useState<{ server: CclinkServer; thisMachine: boolean } | null>(
    null,
  )
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const check = async (): Promise<void> => {
    setChecking(true)
    setRemoveError(null)
    try {
      await Promise.all([
        useCclinkStore.getState().refreshServers(),
        useAgentHostStatusStore.getState().identify(true),
      ])
    } finally {
      setChecking(false)
    }
  }

  const remove = async (serverId: string): Promise<void> => {
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      const account = useCclinkStore.getState().session.user?.id
      await window.cclinkStudio.cclink.unpairServer(serverId)
      if (account !== useCclinkStore.getState().session.user?.id) return
      forgetMachineDrafts('cclink', serverId)
      setRemoving(null)
      const result = await useCclinkStore.getState().refreshServers()
      if (!result || result.some((s) => s.id === serverId))
        setRemoveError('解绑结果待核实，请刷新状态。')
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      setRemoveError(text.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setRemoveBusy(false)
    }
  }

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
    const status = stale ? { label: '待核实', tone: 'muted' as const } : STATUS[server.status]
    return (
      <HostCard
        transport="cclink"
        machineId={server.id}
        guidance={
          thisMachine
            ? '本机托管由「允许访问本机」管理。'
            : '主机重启后请确认已登录系统，并启动 Studio 托管或自行管理的 Agent。配对保留时无需重新发码。'
        }
        checkLabel="刷新状态"
        key={server.id}
        name={server.name}
        tags={tags}
        status={seen && !stale ? { ...status, label: `${status.label} · ${seen}` } : status}
        summary={[
          server.hostname !== server.name ? `主机名　${server.hostname}` : '',
          server.os ? `系统　${server.os}` : '',
          `ID　${idSuffix(server.id)}`,
        ]
          .filter(Boolean)
          .join('　·　')}
        open={{
          disabled: stale || thisMachine || server.status !== 'online' || !realtimeOnline,
          title: thisMachine
            ? '这是这台电脑，本地项目请直接在工作区打开'
            : server.status !== 'online'
              ? server.status === 'connecting'
                ? '主机正在连接，上线后才能打开远程项目'
                : '主机离线，上线后才能打开远程项目'
              : undefined,
          onOpen: () => {
            useAppPageStore.getState().showWorkbench()
            useWorkspaceOpenStore.getState().showRemote(server.id)
          },
        }}
        busy={checking}
        onCheck={() => void check()}
        rename={{ unavailable: RENAME_UNAVAILABLE }}
        remove={
          stale
            ? { unavailable: '请先刷新主机列表' }
            : {
                onRemove: () => {
                  setRemoveError(null)
                  setRemoving({ server, thisMachine })
                },
              }
        }
      />
    )
  }

  return (
    <div className="compute-slots cc-host-list">
      {stale && (
        <p className="cs-banner" role="status">
          未能核实最新主机列表。{lastCheck && '上次核对 ' + new Date(lastCheck).toLocaleString()}{' '}
          <button disabled={checking} onClick={() => void check()}>
            重新检查
          </button>
        </p>
      )}
      {!removing && removeError && <p role="alert">{removeError}</p>}
      {duplicates.size > 0 && (
        <p className="cs-banner" role="status">
          发现同名主机：{[...duplicates].join('、')}。请按 ID 尾码和最后在线时间核对，
          不再使用的旧记录可点「移除」从账号中删除。
        </p>
      )}
      {remote.map((server) => card(server, false))}
      {!stale && servers.length === 0 && <p className="cs-muted">暂无已配对主机</p>}
      {local && (
        <>
          <div className="cs-muted cs-small cc-host-list-local">
            这台电脑 · 由本机 CCLink Agent 识别，不是可以连接的其他电脑
          </div>
          {card(local, true)}
        </>
      )}
      {removing && (
        <RemoveMachineDialog
          name={removing.server.name}
          busy={removeBusy}
          error={removeError}
          confirmLabel="从账号删除"
          onClose={() => {
            if (!removeBusy) setRemoving(null)
          }}
          onConfirm={() => void remove(removing.server.id)}
          notes={
            <>
              <li>
                将从你的 CCLink 账号中删除这台主机（ID {idSuffix(removing.server.id)}
                {removing.server.status === 'offline'
                  ? `，${lastSeenText(removing.server.lastSeen) ?? '离线'}`
                  : '，当前在线'}
                ）。<strong>这个账号的所有设备</strong>，包括手机和其他
                Studio，都将不再能连接它，与在手机 App 中删除主机相同。
              </li>
              <li>正在打开的这台主机的远程项目、对话和终端会断开。其他账号对它的访问不受影响。</li>
              {removing.thisMachine ? (
                <li>
                  这是这台电脑。删除后本账号的设备将无法远程访问它；本机托管和本地项目不受影响。
                </li>
              ) : (
                <li>以后要再使用，需在那台电脑上重新输入配对码。</li>
              )}
            </>
          }
        />
      )}
    </div>
  )
}
