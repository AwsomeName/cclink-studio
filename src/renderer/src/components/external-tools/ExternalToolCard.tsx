import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EXTERNAL_TOOLS,
  type ExternalToolId,
  type ExternalToolStatus,
} from '@shared/external-tools'
import { useToastStore } from '../common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import './external-tools.css'

const STATE_LABEL: Record<ExternalToolStatus['state'], string> = {
  ready: '就绪',
  missing: '未安装',
  unusable: '不可用',
  checking: '检测中',
}

interface ExternalToolCardProps {
  toolId: ExternalToolId
  /** Given by a list that already detected every tool; otherwise the card detects its own tool. */
  status?: ExternalToolStatus | null
  onStatus?: (status: ExternalToolStatus) => void
  /** Called once a re-check finds the tool usable, so the feature can carry on. */
  onReady?: (status: ExternalToolStatus) => void
}

/**
 * The single card for a third-party program: same look and actions in settings and inside a
 * feature that needs the tool. Studio only detects and points the way; the user installs.
 */
export function ExternalToolCard({
  toolId,
  status: given,
  onStatus,
  onReady,
}: ExternalToolCardProps): React.ReactElement {
  const info = EXTERNAL_TOOLS[toolId]
  const [own, setOwn] = useState<ExternalToolStatus | null>(null)
  const [busy, setBusy] = useState<'check' | 'path' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const showToast = useToastStore((state) => state.show)
  const status = given !== undefined ? given : own
  const callbacks = useRef({ onStatus, onReady })
  callbacks.current = { onStatus, onReady }

  const accept = useCallback((next: ExternalToolStatus, wasReady: boolean): void => {
    setOwn(next)
    callbacks.current.onStatus?.(next)
    if (next.state === 'ready' && !wasReady) callbacks.current.onReady?.(next)
  }, [])

  const check = useCallback(async (): Promise<void> => {
    setBusy('check')
    setError(null)
    const wasReady = status?.state === 'ready'
    try {
      accept(await window.cclinkStudio.runtimeComponents.checkExternalTool(toolId), wasReady)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }, [accept, status?.state, toolId])

  // A card used on its own (inside a feature) detects its tool when it appears.
  const standalone = given === undefined
  useEffect(() => {
    if (!standalone) return
    let cancelled = false
    void window.cclinkStudio.runtimeComponents
      .checkExternalTool(toolId)
      .then((next) => {
        if (!cancelled) accept(next, false)
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      cancelled = true
    }
  }, [accept, standalone, toolId])

  const choosePath = async (): Promise<void> => {
    setBusy('path')
    setError(null)
    const wasReady = status?.state === 'ready'
    try {
      const next = await window.cclinkStudio.runtimeComponents.chooseExternalToolPath(toolId)
      if (next) accept(next, wasReady)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const copyCommand = async (): Promise<void> => {
    if (!info.installCommand) return
    await copyTextToClipboard(info.installCommand)
    showToast('安装命令已复制，请在终端里运行', 'success')
  }

  const state = busy === 'check' || !status ? 'checking' : status.state
  return (
    <div className={`external-tool-card ${state}`} data-tool={toolId}>
      <div className="external-tool-main">
        <div className="external-tool-title">
          <strong>{info.name}</strong>
          <span className={`external-tool-state ${state}`}>
            <span />
            {STATE_LABEL[state]}
          </span>
        </div>
        <small className="external-tool-purpose">{info.purpose}</small>
        {status?.version && <small className="external-tool-fact">版本 {status.version}</small>}
        {status?.path && <small className="external-tool-fact">位置 {status.path}</small>}
        {status?.detail && status.state !== 'ready' && (
          <small className="external-tool-detail">{status.detail}</small>
        )}
        {status?.detail && status.state === 'ready' && (
          <small className="external-tool-fact">{status.detail}</small>
        )}
        {error && <small className="external-tool-detail">{error}</small>}
      </div>
      <div className="external-tool-actions">
        <button
          type="button"
          className="settings-secondary-btn"
          disabled={busy !== null}
          onClick={() => void check()}
        >
          {busy === 'check' ? '检测中' : '重新检测'}
        </button>
        {info.pathConfigurable && (
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={busy !== null}
            onClick={() => void choosePath()}
          >
            选择路径
          </button>
        )}
        {status?.state !== 'ready' && info.installCommand && (
          <button
            type="button"
            className="settings-secondary-btn"
            title={info.installCommand}
            onClick={() => void copyCommand()}
          >
            复制安装命令
          </button>
        )}
        <button
          type="button"
          className="settings-secondary-btn"
          onClick={() =>
            void window.cclinkStudio.runtimeComponents
              .openExternalToolWebsite(toolId)
              .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
          }
        >
          打开官网
        </button>
      </div>
    </div>
  )
}
