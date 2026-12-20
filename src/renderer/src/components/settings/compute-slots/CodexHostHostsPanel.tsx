import { IconMonitor, IconLink } from '../../common/Icons'
import { useAppPageStore } from '../../../stores/app-page-store'
import { useWorkspaceOpenStore } from '../../../features/workspace-open/workspace-open-store'
import { LocalCodexHostAccess } from './LocalCodexHostAccess'
import { LocalCodexDesktop } from './LocalCodexDesktop'
import { useEffect, useState } from 'react'
import type { ComputeSlotNode } from '@shared/compute-slots'
import { useEscapeDismiss } from '../../common/dismissable-layer'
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
 * removed. The read-only quota board uses the same store.
 */
export function CodexHostHostsPanel({
  onOpenQuota,
  addDialog,
}: {
  onOpenQuota: () => void
  addDialog?: {
    open: boolean
    change: (tab: 'codexhost' | 'cclink' | null) => void
  }
}): React.ReactElement {
  const api = window.cclinkStudio.computeSlots
  const board = useRuntimeQuotaStore((s) => s.board)
  const error = useRuntimeQuotaStore((s) => s.error)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const run = useRuntimeQuotaStore((s) => s.run)
  const store = useRuntimeQuotaStore.getState
  const [localDialog, setLocalDialog] = useState<CodexHostDialogMode | null>(null)
  const connecting: CodexHostDialogMode | null = addDialog?.open ? { kind: 'add' } : localDialog
  function setConnecting(mode: CodexHostDialogMode | null): void {
    if (addDialog && (mode?.kind === 'add' || addDialog.open)) {
      addDialog.change(mode ? 'codexhost' : null)
    } else setLocalDialog(mode)
  }
  const [removing, setRemoving] = useState<ComputeSlotNode | null>(null)
  const [completed, setCompleted] = useState<string | null>(null)
  const [desktopCheck, setDesktopCheck] = useState(0)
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
      <div className="cs-header">
        <div>
          <h2>远程设备与主机</h2>
          <span className="cs-muted cs-small">连接其他电脑，或让另一台电脑打开本机项目。</span>
        </div>
        <div className="cs-actions">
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
        </div>
      </div>
      <div className="rd-title">
        <IconMonitor size={17} />
        <h3>CodexHost 远程连接</h3>
        <span className="cs-badge">免登录</span>
        <span>浏览文件 · 远程 AI 对话</span>
      </div>
      <div className="rd-card">
        <LocalCodexDesktop computer={local?.endpointSummary} refresh={desktopCheck} />
        <LocalCodexHostAccess
          onReady={() => {
            setDesktopCheck((i) => i + 1)
            void store().discoverLocal()
          }}
        />
      </div>
      <div className="rd-card rd-access rd-row">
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
        <button onClick={() => setConnecting({ kind: 'add' })}>＋ 添加主机</button>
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
      {hosts.map((node) => (
        <HostCard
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
          onCclink={addDialog ? () => addDialog.change('cclink') : undefined}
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

function HostCard({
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
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const status = busy ? NODE_STATUS.probing : NODE_STATUS[node.status]
  const broken = node.status === 'auth-failed' || node.status === 'unreachable'
  const name = draft?.trim()
  const [address, ...hostname] = node.endpointSummary.split(' · ')
  useEscapeDismiss(draft !== null, () => {
    if (!saving) setDraft(null)
  })

  async function saveName(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!name || name === node.name || saving) return
    setSaving(true)
    try {
      if (await onRename(name)) setDraft(null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="cs-node cs-host" aria-label={node.name}>
      <header className="cs-node-head">
        <div className="cs-node-title">
          <strong>{node.name}</strong>
          <span className={`cs-badge cs-source-${node.thisMachine ? 'local' : 'codexhost'}`}>
            {detectedHere ? '本机' : node.thisMachine ? '本机回环' : '远程'}
          </span>
          <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
        </div>
        {draft === null && (
          <div className="cs-actions">
            {node.nodeId.startsWith('codexhost:') && (
              <button
                className="cs-primary"
                disabled={!node.online || busy}
                onClick={() => {
                  useAppPageStore.getState().showWorkbench()
                  useWorkspaceOpenStore
                    .getState()
                    .show('codexhost', { initialMachineId: node.nodeId.slice('codexhost:'.length) })
                }}
              >
                打开远程项目
              </button>
            )}
            {node.capabilities.canRename && (
              <button onClick={() => setDraft(node.name)}>重命名</button>
            )}
            {busy ? (
              <button onClick={onCancel}>取消检查</button>
            ) : (
              <button onClick={onCheck}>检查连接</button>
            )}
            {node.thisMachine && node.status === 'auth-failed' && detectedHere && (
              <button onClick={onImport}>重新读取本机令牌</button>
            )}
            {node.capabilities.canUpdateAuth && !node.thisMachine && (
              <button className={broken ? 'cs-primary' : undefined} onClick={onUpdate}>
                更新连接
              </button>
            )}
            {node.capabilities.canRemove && <button onClick={onRemove}>移除</button>}
          </div>
        )}
      </header>
      <div className="cs-muted cs-small">
        连接地址　{address}
        {hostname.length > 0 && `　·　主机名　${hostname.join(' · ')}`}
        {node.sourceVersion && `　·　CodexHost v${node.sourceVersion}`}
      </div>
      {draft !== null && (
        <form className="cs-actions cs-rename" onSubmit={saveName}>
          <input
            aria-label="主机名称"
            autoFocus
            maxLength={64}
            value={draft}
            disabled={saving}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setDraft(event.currentTarget.value)}
          />
          <button
            className="cs-primary"
            type="submit"
            disabled={saving || !name || name === node.name}
          >
            {saving ? '保存中…' : '保存'}
          </button>
          <button type="button" disabled={saving} onClick={() => setDraft(null)}>
            取消
          </button>
          <span className="cs-muted cs-small">只修改本机 Studio 中的显示名称。</span>
        </form>
      )}
      {node.detail && (
        <p className={`cs-node-detail cs-${node.online ? 'warn' : 'bad'}`}>{node.detail}</p>
      )}
      {node.diagnostics.length > 0 && (
        <button
          className="cs-link"
          aria-expanded={showDiagnostics}
          onClick={() => setShowDiagnostics(!showDiagnostics)}
        >
          {showDiagnostics ? '收起诊断' : '查看诊断'}
        </button>
      )}
      {showDiagnostics && node.diagnostics.length > 0 && (
        <ul className="cs-diagnostics">
          {node.diagnostics.map((entry, index) => (
            <li key={index}>
              {entry.step} · {entry.errorCode ?? 'OK'}
              {entry.detail ? ` · ${entry.detail}` : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
