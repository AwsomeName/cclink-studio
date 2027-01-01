import { forgetMachineDrafts } from '../../../features/agent-conversations/remote-conversation-snapshot'
import { CodexHostRoutesDialog } from './CodexHostRoutesDialog'
import { ExternalToolCard } from '../../external-tools/ExternalToolCard'
import {
  hostConnection,
  useHostConnections,
} from '../../../features/codexhost-workspace/host-connection'
import { useCodexHostSessionStore } from '../../../features/codexhost-workspace/codexhost-session-store'
import { isProbeOutdated } from '../../../features/runtime-quota/remote-hosts'
import { LoginStartupRow } from '../LoginStartupRow'
import { IconLink } from '../../common/Icons'
import { useAppPageStore } from '../../../stores/app-page-store'
import { useWorkspaceOpenStore } from '../../../features/workspace-open/workspace-open-store'
import { LocalCodexHostAccess } from './LocalCodexHostAccess'
import { LocalCodexDesktop } from './LocalCodexDesktop'
import { useEffect, useState } from 'react'
import type { ComputeSlotNode } from '@shared/compute-slots'
import { HostCard, type HostCardAction } from '../HostCard'
import { NODE_STATUS } from './compute-slots-view'
import { useRuntimeQuotaStore } from '../../../features/runtime-quota/runtime-quota-store'
import { LocalCodexHostImportDialog } from '../../../features/runtime-quota/LocalCodexHostImportDialog'
import {
  CodexHostConnectionDialog,
  RemoveMachineDialog,
  type CodexHostDialogMode,
} from './CodexHostConnectionDialog'
import '../../../features/runtime-quota/runtime-quota.css'
import './compute-slots.css'

/**
 * 设置 → 远程与共享 → CodexHost → CodexHost 主机: where computers are paired, updated and
 * removed. The read-only quota board uses the same store.
 */
export function CodexHostHostsPanel({
  onOpenQuota,
  incoming = false,
  onManageHost,
}: {
  onOpenQuota: () => void
  incoming?: boolean
  onManageHost?: () => void
}): React.ReactElement {
  const api = window.cclinkStudio.computeSlots
  const board = useRuntimeQuotaStore((s) => s.board)
  const error = useRuntimeQuotaStore((s) => s.error)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const run = useRuntimeQuotaStore((s) => s.run)
  const store = useRuntimeQuotaStore.getState
  const [connecting, setConnecting] = useState<CodexHostDialogMode | null>(null)
  const [removing, setRemoving] = useState<ComputeSlotNode | null>(null)
  const [completed, setCompleted] = useState<string | null>(null)
  const [installed, setInstalled] = useState(0)
  const [desktopCheck, setDesktopCheck] = useState(0)
  const [componentCheck, setComponentCheck] = useState(0)
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    void store().load()
    void store().discoverLocal()
  }, [store])

  const offer = candidate && !candidate.existingNodeId ? candidate : null
  const local = board?.nodes.find((node) => node.source === 'local')
  const hosts = (board?.nodes ?? []).filter((node) => node.source === 'codexhost')
  const otherComputers = hosts.filter((node) => !node.thisMachine).length
  const refreshing =
    busy.has('*') || hosts.some((node) => busy.has(node.nodeId) || node.status === 'probing')

  return (
    <div className="compute-slots cs-hosts">
      {incoming ? (
        <>
          {onManageHost && (
            <ExternalToolCard
              key={componentCheck}
              toolId="codexhost"
              summary
              link={{ label: '去组件管理 →', action: onManageHost }}
              onReady={() => {
                setInstalled((i) => i + 1)
                setDesktopCheck((i) => i + 1)
              }}
            />
          )}
          <div className="rd-card">
            <LocalCodexDesktop
              computer={local?.endpointSummary}
              refresh={desktopCheck}
              onRecheck={() => setComponentCheck((i) => i + 1)}
            />
            <LocalCodexHostAccess
              computer={local?.endpointSummary}
              key={installed}
              onReady={() => {
                setDesktopCheck((i) => i + 1)
                void store().discoverLocal()
              }}
            />
          </div>
          <h3>重启后恢复访问</h3>
          <LoginStartupRow target="codexhost" refresh={desktopCheck} />
        </>
      ) : (
        <>
          <div className="rd-card rd-access rd-row cs-header">
            <span className="rd-mark">
              <IconLink size={19} />
            </span>
            <div className="rd-grow">
              <strong>我连接的其他电脑</strong>
              <div className="cs-muted cs-small">
                {board && otherComputers === 0 ? '还没有添加其他电脑。' : ''}
                在这里粘贴另一台电脑生成的登录链接。
              </div>
            </div>
            <button
              disabled={refreshing}
              onClick={() => {
                void store().refreshNodes(hosts.map((node) => node.nodeId))
                void store().discoverLocal()
              }}
            >
              {refreshing ? '正在检查…' : '检查全部连接'}
            </button>
            <button onClick={onOpenQuota}>查看运行时额度 ↗</button>
            <button className="cs-primary" onClick={() => setConnecting({ kind: 'add' })}>
              ＋ 添加主机
            </button>
          </div>
          {completed && (
            <div role="status" className="cs-pair-success">
              {completed} <button onClick={onOpenQuota}>查看运行时额度 ↗</button>
              <button onClick={() => setCompleted(null)}>知道了</button>
            </div>
          )}
        </>
      )}
      {offer && (
        <p className="cs-banner">
          检测到本机 CodexHost（{new URL(offer.origin).host}
          {offer.version ? ` · v${offer.version}` : ''}），接入后可打开本机的 CodexHost
          工作空间、查看本机 Claude 订阅等额度。{' '}
          <button className="cs-primary" onClick={() => setImporting(true)}>
            一键接入
          </button>
        </p>
      )}
      {error && (
        <p className="cs-banner cs-banner-bad" role="alert">
          {error}
        </p>
      )}
      {!board && !error && <p className="cs-muted">正在读取…</p>}
      {hosts
        .filter((node) => !incoming || node.thisMachine)
        .map((node) => (
          <CodexHostCard
            key={node.nodeId}
            node={node}
            busy={busy.has(node.nodeId) || node.status === 'probing'}
            detectedHere={candidate?.existingNodeId === node.nodeId}
            onCheck={() => void store().refreshNodes([node.nodeId])}
            onCancel={() => store().cancel(node.nodeId)}
            onRename={async (name) => {
              const ok = await run('rename:' + node.nodeId, () =>
                api.renameNode({ nodeId: node.nodeId, name }),
              )
              if (ok) setCompleted(null)
              return ok
            }}
            onImport={() => setImporting(true)}
            onUpdate={() =>
              setConnecting({
                kind: 'update',
                nodeId: node.nodeId,
                name: node.name,
                host: node.endpointSummary.split(' · ')[0],
              })
            }
            onRemove={() => setRemoving(node)}
          />
        ))}

      {connecting && (
        <CodexHostConnectionDialog
          mode={connecting}
          localCandidate={candidate}
          onUseLocalImport={() => {
            setConnecting(null)
            setImporting(true)
          }}
          hasRemoteHost={otherComputers > 0}
          onSaved={(next, id) => {
            store().acceptBoard(next, id)
            const node = next.nodes.find((item) => item.nodeId === id)
            if (node)
              setCompleted(
                `已保存主机「${node.name}」 · ${node.endpointSummary}${node.sourceVersion ? ' · v' + node.sourceVersion : ''} · ${node.online ? '已完成首次只读探测' : '请检查连接状态'}`,
              )
          }}
          onClose={() => setConnecting(null)}
        />
      )}
      {removing && (
        <RemoveMachineDialog
          name={removing.name}
          busy={busy.has(removing.nodeId)}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const nodeId = removing.nodeId
            void run(nodeId, () => api.removeNode({ nodeId })).then((ok) => {
              if (!ok) return
              forgetMachineDrafts('codexhost', nodeId.slice('codexhost:'.length))
              setRemoving(null)
              setCompleted(null)
              // A removed local CodexHost can be imported again: look for it afresh.
              void store().discoverLocal()
            })
          }}
        />
      )}
      {importing && candidate && (
        <LocalCodexHostImportDialog
          candidate={candidate}
          busy={busy.has('import')}
          error={error}
          onClose={() => setImporting(false)}
          onConfirm={() => {
            void store()
              .importLocal(candidate.origin)
              .then((ok) => {
                if (!ok) return
                setImporting(false)
                setCompleted(null)
              })
          }}
        />
      )}
    </div>
  )
}

/** Maps a CodexHost node into the shared host card. */
function CodexHostCard({
  node,
  busy,
  detectedHere,
  onCheck,
  onCancel,
  onRename,
  onImport,
  onUpdate,
  onRemove,
}: {
  node: ComputeSlotNode
  busy: boolean
  detectedHere: boolean
  onCheck: () => void
  onCancel: () => void
  onRename: (name: string) => Promise<boolean>
  onImport: () => void
  onUpdate: () => void
  onRemove: () => void
}): React.ReactElement {
  const [routes, setRoutes] = useState(false)
  const [address, ...hostname] = node.endpointSummary.split(' · ')
  const machineId = node.nodeId.startsWith('codexhost:')
    ? node.nodeId.slice('codexhost:'.length)
    : null
  const connections = useHostConnections()
  const connection = machineId
    ? hostConnection(machineId, connections, connections.openRemoteWorkspaceRefs)
    : undefined
  const interruptedAt = useCodexHostSessionStore((s) =>
    machineId ? (s.interruptedAt[machineId] ?? 0) : 0,
  )
  const outdated = !connection && isProbeOutdated(node, interruptedAt)
  const live = connection?.link
  const online = connection ? live === 'online' && !connection.localOffline : node.online
  const blocked =
    connection?.blocked ?? (node.status === 'auth-failed' || node.status === 'incompatible')
  const status = busy
    ? NODE_STATUS.probing
    : connection
      ? {
          label: connection.label,
          tone: online ? ('ok' as const) : blocked ? ('bad' as const) : ('warn' as const),
        }
      : outdated
        ? { label: '待核实', tone: 'warn' as const }
        : NODE_STATUS[node.status]
  const extraActions: HostCardAction[] = []
  if (node.thisMachine && node.status === 'auth-failed' && detectedHere)
    extraActions.push({ label: '重新读取本机令牌', onClick: onImport })
  if (node.capabilities.canUpdateAuth && !node.thisMachine)
    extraActions.push(
      { label: '添加连接地址', onClick: () => setRoutes(true), primary: true },
      { label: '更新连接', onClick: onUpdate, primary: blocked },
    )
  return (
    <>
      {routes && <CodexHostRoutesDialog nodeId={node.nodeId} onClose={() => setRoutes(false)} />}
      <HostCard
        transport="codexhost"
        machineId={machineId ?? node.nodeId}
        guidance={
          node.thisMachine
            ? '本机服务由「允许访问本机」管理。'
            : '若电脑刚重启，请确认已登录系统，CodexHost 和原入口正在运行。可离线添加多个连接地址，或用原主机的新登录链接更新连接。'
        }
        checkLabel={!online && !blocked ? '原址重试' : undefined}
        name={node.name}
        tags={[
          {
            label: detectedHere ? '本机' : node.thisMachine ? '本机回环' : '远程',
            className: `cs-source-${node.thisMachine ? 'local' : 'codexhost'}`,
          },
        ]}
        status={status}
        summary={[
          node.addresses?.length === 0
            ? '待添加地址'
            : `连接地址　${node.addresses?.find((a) => a.status === 'selected')?.address ?? address}`,
          node.addresses && node.addresses.length > 1
            ? '共 ' + node.addresses.length + ' 条 · 局域网优先'
            : '',
          !live && node.observedAt ? '上次成功 ' + new Date(node.observedAt).toLocaleString() : '',
          hostname.length > 0 ? `主机名　${hostname.join(' · ')}` : '',
          node.sourceVersion ? `CodexHost v${node.sourceVersion}` : '',
        ]
          .filter(Boolean)
          .join('　·　')}
        open={
          machineId
            ? {
                disabled: !online,
                onOpen: () => {
                  useAppPageStore.getState().showWorkbench()
                  useWorkspaceOpenStore
                    .getState()
                    .show('codexhost', { initialMachineId: machineId })
                },
              }
            : undefined
        }
        busy={busy}
        onCheck={onCheck}
        onCancel={onCancel}
        rename={
          node.capabilities.canRename
            ? { onRename, hint: '只修改本机 Studio 中的显示名称。' }
            : null
        }
        extraActions={extraActions}
        remove={node.capabilities.canRemove ? { onRemove } : null}
        detail={
          connection?.retry
            ? {
                text: '保留原项目，等待主机恢复。无需重新添加。' + (connection.recovery ?? ''),
                bad: false,
              }
            : connection?.blocked
              ? { text: connection.recovery!, bad: true }
              : !live && node.detail
                ? { text: node.detail, bad: !node.online }
                : null
        }
        diagnostics={node.diagnostics}
      />
    </>
  )
}
