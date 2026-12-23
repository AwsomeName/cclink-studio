import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { CodexHostRouteAction, CodexHostOriginKind } from '@shared/compute-slots'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useEscapeDismiss } from '../../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../common/floating-surface-registry'
import { useRuntimeQuotaStore } from '../../../features/runtime-quota/runtime-quota-store'
import { useCodexHostSessionStore } from '../../../features/codexhost-workspace/codexhost-session-store'
import { useOpenProjectsStore } from '../../../stores/open-projects-store'
import './compute-slots.css'
import './codexhost-routes.css'

const names: Record<CodexHostOriginKind, string> = {
  lan: '局域网',
  tailscale: 'Tailscale',
  https: '公网',
  loopback: '本机',
  'relay-v2': '公网中转',
}

export function CodexHostRoutesDialog({
  nodeId,
  onClose,
}: {
  nodeId: string
  onClose: () => void
}) {
  const node = useRuntimeQuotaStore((s) => s.board?.nodes.find((n) => n.nodeId === nodeId))
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [remove, setRemove] = useState('')
  const [adding, setAdding] = useState(true)
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, onClose)
  const api = window.cclinkStudio.computeSlots
  const addresses = node?.addresses ?? []
  const selected = addresses.find((a) => a.status === 'selected')
  const checking = addresses.find((a) => a.status === 'checking')
  const machineId = nodeId.slice('codexhost:'.length)
  const link = useCodexHostSessionStore((s) => s.links[machineId])
  async function edit(action: CodexHostRouteAction) {
    setBusy(true)
    setError('')
    try {
      const result = await api.editRoutes(action)
      if (!result.success) {
        setError(result.error.message)
        return
      }
      useRuntimeQuotaStore.getState().acceptBoard(result.value)
      setRemove('')
      if (action.action === 'add' || action.action === 'link') {
        setInput('')
        setAdding(false)
      }
    } catch {
      setError('未能更新连接地址，请重试')
    } finally {
      setBusy(false)
    }
  }
  async function paste() {
    const draftId = crypto.randomUUID()
    setBusy(true)
    try {
      const preview = await api.previewCodexHostInput({ connection: { draftId } })
      if (!preview.success) {
        setError(preview.error.message)
        return
      }
      if (!preview.value.ok) {
        setError(preview.value.message)
        return
      }
      await edit({ nodeId, action: 'link', draftId })
    } catch {
      setError('未能读取登录链接')
    } finally {
      setBusy(false)
      void api.clearCodexHostDraft({ draftId })
    }
  }
  const lines = input
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  return createPortal(
    <div
      className="compute-slots cs-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="连接地址管理"
    >
      <div className="cs-dialog cs-routes">
        <header className="cs-toolbar">
          <div>
            <h3>{node?.name ?? '主机已移除'} · 连接地址</h3>
            <span className="cs-muted">已配对主机可离线添加地址。优先检查局域网，接通即停。</span>
          </div>
          <button onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>
        <div className="cs-toolbar">
          <strong role="status">
            {checking
              ? '正在检查 ' + checking.address
              : selected
                ? (link === 'online' ? '当前连接 · ' : '已核验 · ') +
                  names[selected.kind] +
                  ' · ' +
                  selected.address
                : '已保存 ' + addresses.length + ' 条地址'}
          </strong>
          <div className="cs-actions">
            <button
              disabled={busy || !!checking || !addresses.length}
              onClick={() => void edit({ nodeId, action: 'check' })}
            >
              重新检查
            </button>
            <button
              disabled={!node || busy}
              className="cs-primary"
              onClick={() => setAdding(!adding)}
            >
              {adding ? '收起表单' : '＋ 添加连接地址'}
            </button>
          </div>
        </div>
        {adding && node && (
          <div className="cs-route-form">
            <label>
              添加连接地址 · 每行一条
              <textarea
                rows={3}
                spellCheck={false}
                autoComplete="off"
                disabled={busy}
                value={input}
                placeholder={'http://192.168.1.20:56947\nhttps://your-host.example.com'}
                onChange={(e) => {
                  if (/[?#@{}]/.test(e.target.value)) {
                    setError('登录链接请使用下方「粘贴完整登录链接」')
                    return
                  }
                  setError('')
                  setInput(e.target.value)
                }}
              />
            </label>
            <div className="cs-muted">
              仅填写你信任的主机地址。HTTP 明文连接需确认设备。Relay v2
              或不同凭据请使用完整登录链接。
            </div>
            <div className="cs-actions">
              <button disabled={busy} onClick={() => void paste()}>
                粘贴完整登录链接
              </button>
              <button
                disabled={!lines.length || busy}
                className="cs-primary"
                onClick={() => void edit({ nodeId, action: 'add', addresses: lines })}
              >
                保存并检查{lines.length ? '（' + lines.length + '）' : ''}
              </button>
            </div>
          </div>
        )}
        {error && (
          <div role="alert" className="cs-banner cs-banner-bad">
            {error}
          </div>
        )}
        {!addresses.length && (
          <div className="cs-muted">暂无可用地址。主机配对、项目和会话仍保留。</div>
        )}
        <div>
          {addresses.map((a, i) => (
            <div className={'cs-route-row ' + a.status} key={a.id}>
              <span>
                #{i + 1}　{names[a.kind]}
              </span>
              <code>{a.address}</code>
              <span>{a.detail}</span>
              <div className="cs-actions">
                {a.status === 'trust' && (
                  <button
                    disabled={busy}
                    onClick={() => void edit({ nodeId, action: 'trust', addressId: a.id })}
                  >
                    信任并检查
                  </button>
                )}
                {remove === a.id ? (
                  <>
                    <button
                      disabled={busy}
                      onClick={() => void edit({ nodeId, action: 'remove', addressId: a.id })}
                    >
                      确认移除地址
                    </button>
                    <button onClick={() => setRemove('')}>取消</button>
                  </>
                ) : (
                  <button disabled={busy} onClick={() => setRemove(a.id)}>
                    移除
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        <Recovery machineId={machineId} />
        <div className="cs-toolbar">
          <span className="cs-muted">关闭窗口后，已打开项目仍会自动重连。</span>
          <button onClick={onClose}>完成</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function Recovery({ machineId }: { machineId: string }) {
  const refs = useOpenProjectsStore((s) => s.openRemoteWorkspaceRefs).filter(
    (r) => r.transport === 'codexhost' && r.endpointId === machineId,
  )
  const { links, workspaces, restoring, viewErrors, views, drafts, held } =
    useCodexHostSessionStore()
  if (!refs.length) return null
  const online = links[machineId] === 'online'
  return (
    <section>
      <strong>远程项目与会话 · {online ? '已接通，按需同步' : '等待恢复连接'}</strong>
      <div className="cs-route-projects">
        {refs.map((ref) => {
          const key = workspaceRefKey(ref)
          if (!key) return null
          const entry = workspaces[key]
          const sessions = entry?.data?.sessions.filter((item) => !item.archivedAt) ?? []
          return (
            <div key={key}>
              <b>{ref.path}</b> ·{' '}
              {entry?.error ?? (entry?.data ? sessions.length + ' 个会话' : '等待同步')}
              {sessions.map((session) => {
                const id = session.id,
                  view = views[id]
                const status = !online
                  ? '保留现场'
                  : restoring[id]
                    ? '正在核对'
                    : viewErrors[id]
                      ? '待重试'
                      : held[id] || view?.delivery?.state === 'unknown'
                        ? '送达待核对'
                        : view?.interactions.length
                          ? '待你确认'
                          : view?.activeTurnId
                            ? '运行中'
                            : view?.delivery?.state === 'accepted'
                              ? '已送达'
                              : view
                                ? '已打开'
                                : '按需加载'
                return (
                  <div key={id} className="cs-route-thread">
                    <span>{session.title || '未命名会话'}</span>
                    <span>
                      {drafts[id] ? '草稿 · ' : ''}
                      {status}
                    </span>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </section>
  )
}
