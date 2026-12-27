import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { useEffect, useRef, useState } from 'react'
import { RemoteHostIcon } from '../common/RemoteHostIcon'
import { useEscapeDismiss } from '../common/dismissable-layer'
import type { Tone } from './compute-slots/compute-slots-view'
import './compute-slots/compute-slots.css'

/** An action the source cannot offer yet: shown disabled, with the reason as its tooltip. */
export interface HostCardUnavailable {
  unavailable: string
}

export interface HostCardAction {
  label: string
  onClick: () => void
  primary?: boolean
}

export interface HostCardProps {
  name: string
  transport: 'cclink' | 'codexhost'
  machineId: string
  guidance: string
  checkLabel?: string
  tags: Array<{ label: string; className?: string }>
  status: { label: string; tone: Tone }
  /** One line of facts: address, host name, system, id suffix, last seen. */
  summary: string
  open?: { disabled: boolean; title?: string; onOpen: () => void }
  busy: boolean
  onCheck: () => void
  onCancel?: () => void
  /** null hides the action; `unavailable` shows it disabled with the reason. */
  rename:
    | { onRename: (name: string) => Promise<boolean>; hint: string }
    | HostCardUnavailable
    | null
  extraActions?: HostCardAction[]
  remove: { onRemove: () => void } | HostCardUnavailable | null
  detail?: { text: string; bad: boolean } | null
  diagnostics?: Array<{ step: string; errorCode: string | null; detail: string | null }>
}

/**
 * The one host card of the two independent settings panels. CodexHost and CCLink hosts show the same facts and
 * actions in the same order; a source that cannot do something says why instead of hiding it.
 * Each source keeps its own state owner and only maps its host into these props.
 */
export function HostCard({
  name,
  transport,
  machineId,
  guidance,
  checkLabel,
  tags,
  status,
  summary,
  open,
  busy,
  onCheck,
  onCancel,
  rename,
  extraActions = [],
  remove,
  detail,
  diagnostics = [],
}: HostCardProps): React.ReactElement {
  const target = useAppPageStore((s) => s.settingsSection === transport + ':' + machineId)
  const root = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(target)
  const [openError, setOpenError] = useState('')
  const refs = useOpenProjectsStore((s) => s.openRemoteWorkspaceRefs)
  const projects = refs.filter((r) => r.transport === transport && r.endpointId === machineId)
  useEffect(() => {
    if (target) {
      setExpanded(true)
      root.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [target])
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const nextName = draft?.trim()
  useEscapeDismiss(draft !== null, () => {
    if (!saving) setDraft(null)
  })

  async function saveName(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!rename || 'unavailable' in rename || !nextName || nextName === name || saving) return
    setSaving(true)
    try {
      if (await rename.onRename(nextName)) setDraft(null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section ref={root} className="cs-node cs-host" aria-label={name}>
      <header className="cs-node-head">
        <div className="cs-node-title">
          <span className="cs-host-name">
            <RemoteHostIcon host={{ transport, endpointId: machineId }} size={15} />
            <strong title={name}>{name}</strong>
          </span>
          {tags.map((tag) => (
            <span key={tag.label} className={`cs-badge ${tag.className ?? ''}`}>
              {tag.label}
            </span>
          ))}
          <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
        </div>
        {draft === null && (
          <div className="cs-actions">
            {open && (
              <button
                className="cs-primary"
                disabled={open.disabled || busy}
                title={open.title}
                onClick={open.onOpen}
              >
                打开远程项目
              </button>
            )}
            {busy && onCancel ? (
              <button onClick={onCancel}>取消检查</button>
            ) : (
              <button disabled={busy} onClick={onCheck}>
                {busy ? '正在检查…' : (checkLabel ?? '检查连接')}
              </button>
            )}
            {extraActions
              .filter((a) => a.primary)
              .map((a) => (
                <button key={a.label} className="cs-primary" onClick={a.onClick}>
                  {a.label}
                </button>
              ))}
            <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起' : '管理'}
            </button>
          </div>
        )}
      </header>
      <div className="cs-muted cs-small">{summary}</div>
      {projects.length > 0 && (
        <div className="cs-actions">
          {projects.map((ref) => (
            <button
              key={ref.workspaceId}
              title={ref.path}
              className="cs-link"
              onClick={async () => {
                try {
                  await openWorkspaceRef(ref)
                  useAppPageStore.getState().showWorkbench()
                } catch {
                  setOpenError('暂时无法打开原项目，请检查连接后重试。')
                }
              }}
            >
              返回 {ref.path.split(/[\\/]/).filter(Boolean).pop() || ref.path} ↗
            </button>
          ))}
        </div>
      )}
      {openError && <p role="alert">{openError}</p>}
      {detail && (
        <p className={`cs-node-detail cs-${detail.bad ? 'bad' : 'warn'}`}>{detail.text}</p>
      )}
      <div hidden={!expanded}>
        <p className="cs-muted cs-small">{guidance}</p>
        {draft === null && (
          <div className="cs-actions cs-host-management">
            {rename &&
              ('unavailable' in rename ? (
                <button disabled title={rename.unavailable}>
                  重命名
                </button>
              ) : (
                <button onClick={() => setDraft(name)}>重命名</button>
              ))}
            {extraActions
              .filter((a) => !a.primary)
              .map((action) => (
                <button
                  key={action.label}
                  className={action.primary ? 'cs-primary' : undefined}
                  onClick={action.onClick}
                >
                  {action.label}
                </button>
              ))}
            {remove &&
              ('unavailable' in remove ? (
                <button disabled title={remove.unavailable}>
                  移除
                </button>
              ) : (
                <button onClick={remove.onRemove}>移除</button>
              ))}
          </div>
        )}
        {draft !== null && rename && !('unavailable' in rename) && (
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
              disabled={saving || !nextName || nextName === name}
            >
              {saving ? '保存中…' : '保存'}
            </button>
            <button type="button" disabled={saving} onClick={() => setDraft(null)}>
              取消
            </button>
            <span className="cs-muted cs-small">{rename.hint}</span>
          </form>
        )}
        {diagnostics.length > 0 && (
          <button
            className="cs-link"
            aria-expanded={showDiagnostics}
            onClick={() => setShowDiagnostics(!showDiagnostics)}
          >
            {showDiagnostics ? '收起诊断' : '查看诊断'}
          </button>
        )}
        {showDiagnostics && diagnostics.length > 0 && (
          <ul className="cs-diagnostics">
            {diagnostics.map((entry, index) => (
              <li key={index}>
                {entry.step} · {entry.errorCode ?? 'OK'}
                {entry.detail ? ` · ${entry.detail}` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
