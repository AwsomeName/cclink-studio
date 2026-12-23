import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EXTERNAL_TOOL_INSTALL_ACTIVE,
  EXTERNAL_TOOLS,
  type ExternalToolId,
  type ExternalToolInstall,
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
  summary?: boolean
  focused?: boolean
  link?: { label: string; action: () => void }
  /** Given by a list that already detected every tool; otherwise the card detects its own tool. */
  status?: ExternalToolStatus | null
  onStatus?: (status: ExternalToolStatus) => void
  /** Called once a re-check finds the tool usable, so the feature can carry on. */
  onReady?: (status: ExternalToolStatus) => void
}

/**
 * The single card for a third-party program: same look and actions in settings and inside a
 * feature that needs the tool. Studio detects and points the way; a few tools with a pinned
 * official build can also be installed into `~/Applications` with one click.
 */
export function ExternalToolCard({
  toolId,
  summary = false,
  focused = false,
  link,
  status: given,
  onStatus,
  onReady,
}: ExternalToolCardProps): React.ReactElement {
  const info = EXTERNAL_TOOLS[toolId]
  const card = useRef<HTMLDivElement>(null)
  const [own, setOwn] = useState<ExternalToolStatus | null>(null)
  const [busy, setBusy] = useState<'check' | 'path' | 'install' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const showToast = useToastStore((state) => state.show)
  const status = given !== undefined ? given : own
  const loaded = !!status
  useEffect(() => {
    if (focused && loaded) {
      card.current?.focus({ preventScroll: true })
      card.current?.scrollIntoView({ block: 'center' })
    }
  }, [focused, loaded])
  const callbacks = useRef({ onStatus, onReady })
  callbacks.current = { onStatus, onReady }

  const accept = useCallback((next: ExternalToolStatus, wasReady: boolean): void => {
    setOwn(next)
    callbacks.current.onStatus?.(next)
    if (next.state === 'ready' && !wasReady) callbacks.current.onReady?.(next)
  }, [])

  const check = useCallback(async (): Promise<ExternalToolStatus | null> => {
    setBusy('check')
    setError(null)
    const wasReady = status?.state === 'ready'
    try {
      const next = await window.cclinkStudio.runtimeComponents.checkExternalTool(toolId)
      accept(next, wasReady)
      return next
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return null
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
        if (!cancelled) accept(next, summary)
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      cancelled = true
    }
  }, [accept, standalone, toolId, summary])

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

  // While an install runs in the main process, follow its progress from the cached list.
  const installing = isActive(status?.install)
  const latest = useRef(status)
  latest.current = status
  useEffect(() => {
    if (!installing) return
    const timer = window.setInterval(() => {
      void window.cclinkStudio.runtimeComponents
        .listExternalTools()
        .then((list) => {
          const next = list.find((item) => item.id === toolId)
          if (next) accept(next, latest.current?.state === 'ready')
        })
        .catch(() => undefined)
    }, 500)
    return () => window.clearInterval(timer)
  }, [accept, installing, toolId])

  const runInstall = async (
    action: 'installExternalTool' | 'cancelExternalToolInstall' | 'uninstallExternalTool',
  ): Promise<void> => {
    if (
      action === 'uninstallExternalTool' &&
      !window.confirm(
        `把 Studio 安装的 ${info.name}（${status?.installedByStudio ?? ''}）移到废纸篓？你自己安装的版本不受影响。`,
      )
    ) {
      return
    }
    setBusy('install')
    setError(null)
    const wasReady = status?.state === 'ready'
    try {
      accept(await window.cclinkStudio.runtimeComponents[action](toolId), wasReady)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const installCommand = info.projectDependency ? status?.installCommand : info.installCommand
  const copyCommand = async (): Promise<void> => {
    if (!installCommand) return
    if (info.projectDependency) {
      // The user may have installed dependencies in the terminal since opening settings.
      const current = await check()
      if (!current) return
      if (current.installCommand !== installCommand) {
        showToast('项目依赖配置已变化，请核对后重新复制', 'info')
        return
      }
    }
    try {
      await copyTextToClipboard(installCommand)
      showToast('安装命令已复制，请在终端里运行', 'success')
    } catch {
      setError('复制安装命令失败，请重试')
    }
  }

  const state = busy === 'check' || !status ? 'checking' : status.state
  const action = status?.installAction
  const canInstall = action ? action !== 'blocked' : state !== 'ready'
  return (
    <div
      className={`external-tool-card ${state}`}
      ref={card}
      tabIndex={focused ? -1 : undefined}
      data-tool={toolId}
    >
      <div className="external-tool-main">
        <div className="external-tool-title">
          <strong>{info.name}</strong>
          <span className={`external-tool-state ${state}`}>
            <span />
            {installing ? '处理中' : action === 'update' ? '可更新' : STATE_LABEL[state]}
          </span>
        </div>
        <small className="external-tool-purpose">{info.purpose}</small>
        {status?.version && <small className="external-tool-fact">版本 {status.version}</small>}
        {!summary && status?.path && (
          <small className="external-tool-fact">位置 {status.path}</small>
        )}
        {status?.detail && !installing && status.state !== 'ready' && (
          <small className="external-tool-detail">{status.detail}</small>
        )}
        {status?.detail && !installing && status.state === 'ready' && (
          <small className="external-tool-fact">{status.detail}</small>
        )}
        {status?.install && <InstallLine install={status.install} />}
        {!summary && status?.installedByStudio && !installing && (
          <small className="external-tool-fact">由 Studio 安装在 {status.installedByStudio}</small>
        )}
        {link && !summary && (
          <button type="button" className="external-tool-link" onClick={link.action}>
            {link.label}
          </button>
        )}
        {error && <small className="external-tool-detail">{error}</small>}
      </div>
      {summary ? (
        link && (
          <button
            type="button"
            className="settings-secondary-btn external-tool-install-btn"
            onClick={link.action}
          >
            {link.label}
          </button>
        )
      ) : (
        <div className="external-tool-actions">
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={busy !== null}
            onClick={() => void check()}
          >
            {busy === 'check' ? '检测中' : '重新检测'}
          </button>
          {info.oneClickInstall && installing && status?.install?.phase === 'downloading' && (
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null}
              onClick={() => void runInstall('cancelExternalToolInstall')}
            >
              暂停
            </button>
          )}
          {info.oneClickInstall && !installing && status && canInstall && (
            <button
              type="button"
              className="settings-secondary-btn external-tool-install-btn"
              disabled={busy !== null || state === 'checking'}
              title={`下载官方 ${info.name} ${info.oneClickInstall.version}，校验文件摘要和发行签名后安装，不需要管理员密码`}
              onClick={() => void runInstall('installExternalTool')}
            >
              {status.install?.phase === 'cancelled'
                ? '继续安装'
                : status.install?.phase === 'failed'
                  ? '重试'
                  : action === 'update'
                    ? '更新'
                    : action === 'repair'
                      ? '修复'
                      : `一键安装（约 ${megabytes(info.oneClickInstall.sizeBytes)}）`}
            </button>
          )}
          {info.systemInstall && installing && (
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null}
              onClick={() => void runInstall('cancelExternalToolInstall')}
            >
              停止等待
            </button>
          )}
          {info.systemInstall && !installing && status && status.state !== 'ready' && (
            <button
              type="button"
              className="settings-secondary-btn external-tool-install-btn"
              disabled={busy !== null || state === 'checking'}
              title="打开 Apple 自带的安装窗口，在窗口里确认后安装"
              onClick={() => void runInstall('installExternalTool')}
            >
              {info.systemInstall.label}
            </button>
          )}
          {status?.installedByStudio && !installing && (
            <button
              type="button"
              className="settings-danger-btn"
              disabled={busy !== null}
              onClick={() => void runInstall('uninstallExternalTool')}
            >
              卸载
            </button>
          )}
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
          {(status?.state !== 'ready' || info.projectDependency) && installCommand && (
            <button
              type="button"
              className="settings-secondary-btn"
              title={installCommand}
              disabled={busy !== null}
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
      )}
    </div>
  )
}

const PHASE_LABEL: Record<ExternalToolInstall['phase'], string> = {
  downloading: '下载中',
  verifying: '校验文件摘要与发行签名',
  installing: '安装中',
  uninstalling: '移到废纸篓',
  failed: '安装失败',
  cancelled: '已暂停',
}

function isActive(install: ExternalToolInstall | null | undefined): boolean {
  return Boolean(install && EXTERNAL_TOOL_INSTALL_ACTIVE.includes(install.phase))
}

function megabytes(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.round(bytes / 1024 / 1024)} MB`
}

function InstallLine({ install }: { install: ExternalToolInstall }): React.ReactElement {
  const bytes =
    install.totalBytes && install.phase === 'downloading'
      ? `（${megabytes(install.receivedBytes)} / ${megabytes(install.totalBytes)}）`
      : ''
  return (
    <div className="external-tool-install" data-phase={install.phase}>
      <small className={install.phase === 'failed' ? 'external-tool-detail' : 'external-tool-fact'}>
        {PHASE_LABEL[install.phase]}
        {install.percent !== null ? ` ${install.percent}%` : ''}
        {bytes}
        {install.message ? `：${install.message}` : ''}
      </small>
      {install.phase === 'downloading' && (
        <progress max={100} value={install.percent ?? 0} aria-label="下载进度" />
      )}
    </div>
  )
}
