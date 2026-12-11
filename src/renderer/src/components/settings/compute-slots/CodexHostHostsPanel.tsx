import { useEffect, useState } from 'react'
import type { ComputeSlotNode } from '@shared/compute-slots'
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
 * 设置 → 资源管理 → 远程设备与主机 → CodexHost 主机: where computers are paired, updated and
 * removed. Same store and dialogs as the 运行时额度 board, which only shows the quotas.
 */
export function CodexHostHostsPanel({
  onOpenQuota,
}: {
  onOpenQuota: () => void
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
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    void store().load()
    void store().discoverLocal()
  }, [store])

  // This is where hosts are managed, so the local offer shows even after “暂不提示” elsewhere.
  const offer = candidate && !candidate.existingNodeId ? candidate : null
  const hosts = (board?.nodes ?? []).filter((node) => node.source === 'codexhost')
  const otherComputers = hosts.filter((node) => !node.thisMachine).length
  const refreshing = busy.has('*')

  return (
    <div className="compute-slots cs-hosts">
      <div className="cs-header">
        <div>
          <h3>CodexHost 主机</h3>
          <p className="cs-muted">
            用来打开远程工作空间、查看那台电脑上 AI 的额度。另一台电脑：点“＋ 添加主机”，粘贴它
            CodexHost 里“复制登录链接”得到的链接。本机：CodexHost
            启动后这里会出现“一键接入”，不用粘贴本机链接。
          </p>
        </div>
        <div className="cs-actions">
          <button onClick={onOpenQuota}>查看运行时额度 ↗</button>
          <button
            disabled={refreshing}
            onClick={() => {
              void store().refreshAll()
              void store().discoverLocal()
            }}
          >
            {refreshing ? '正在检查…' : '检查连接'}
          </button>
          <button className="cs-primary" onClick={() => setConnecting({ kind: 'add' })}>
            ＋ 添加主机
          </button>
        </div>
      </div>

      {completed && (
        <div role="status" className="cs-pair-success">
          {completed} <button onClick={onOpenQuota}>查看运行时额度 ↗</button>
          <button onClick={() => setCompleted(null)}>知道了</button>
        </div>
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
      {board && otherComputers === 0 && (
        <p className="cs-muted cs-small">
          还没有添加其他电脑。在那台电脑的 CodexHost 里点“复制登录链接”，再点这里的“＋
          添加主机”粘贴。
        </p>
      )}

      {hosts.map((node) => {
        const status = busy.has(node.nodeId) ? NODE_STATUS.probing : NODE_STATUS[node.status]
        const broken = node.status === 'auth-failed' || node.status === 'unreachable'
        return (
          <section key={node.nodeId} className="cs-node cs-host" aria-label={node.name}>
            <header className="cs-node-head">
              <div className="cs-node-title">
                <strong>{node.name}</strong>
                <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
                <span className="cs-muted cs-small">
                  {node.endpointSummary}
                  {node.sourceVersion ? ` · v${node.sourceVersion}` : ''}
                </span>
              </div>
              <div className="cs-actions">
                {node.thisMachine &&
                  node.status === 'auth-failed' &&
                  candidate?.existingNodeId === node.nodeId && (
                    <button onClick={() => setImporting(true)}>重新读取本机令牌</button>
                  )}
                {node.capabilities.canUpdateAuth && !node.thisMachine && (
                  <button
                    className={broken ? 'cs-primary' : undefined}
                    onClick={() =>
                      setConnecting({
                        kind: 'update',
                        nodeId: node.nodeId,
                        name: node.name,
                        host: node.endpointSummary.split(' · ')[0],
                      })
                    }
                  >
                    更新连接
                  </button>
                )}
                {node.capabilities.canRemove && (
                  <button onClick={() => setRemoving(node)}>移除</button>
                )}
              </div>
            </header>
            {node.detail && (
              <p className={`cs-node-detail cs-${node.online ? 'warn' : 'bad'}`}>{node.detail}</p>
            )}
          </section>
        )
      })}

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
            useRuntimeQuotaStore.setState({ board: next, error: null })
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
              setRemoving(null)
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
              .then((ok) => ok && setImporting(false))
          }}
        />
      )}
    </div>
  )
}
