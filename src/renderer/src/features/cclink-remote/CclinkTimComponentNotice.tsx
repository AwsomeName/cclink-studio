import type { UseCclinkTimComponentResult } from './use-cclink-tim-component'
import './cclink-tim-component.css'

export function CclinkTimComponentNotice({
  component,
  compact = false,
  onRetry,
}: {
  component: UseCclinkTimComponentResult
  compact?: boolean
  onRetry?: () => void
}): React.ReactElement | null {
  const { status, error, downloading } = component
  if (!status) return null
  if (status.health === 'healthy' && !downloading && !error) return null

  const percent = status.progress?.percent ?? null
  const failureMessage =
    error ||
    (status.failure && status.failure.code !== 'DOWNLOAD_CANCELLED' ? status.failure.message : null)

  if (downloading) {
    const stageText =
      status.phase === 'verifying'
        ? '正在校验 SHA-256 完整性并解包至隔离目录…'
        : status.phase === 'installing'
          ? '正在完成组件安装…'
          : percent !== null
            ? `正在下载组件（npm 官方源，超时自动切 npmmirror）… ${percent}%`
            : '正在连接下载源（npm 官方源，超时自动切 npmmirror）…'
    return (
      <div className="rd-sdk-notice" role="status">
        <div className="rd-sdk-notice-body">
          <strong>正在准备 CCLink 实时通信组件（腾讯 IM SDK v{status.constrainedVersion}）</strong>
          <span>{stageText}</span>
          <div className="cclink-tim-progress" aria-hidden="true">
            <div
              className="cclink-tim-progress-fill"
              style={{ width: `${percent !== null ? Math.max(6, percent) : 24}%` }}
            />
          </div>
        </div>
        {status.phase === 'downloading' && (
          <button
            type="button"
            className="settings-secondary-btn"
            onClick={() => void component.cancel()}
          >
            取消
          </button>
        )}
      </div>
    )
  }

  if (status.health === 'damaged') {
    return (
      <div className="rd-sdk-notice cclink-tim-notice-error" role="alert">
        <div className="rd-sdk-notice-body">
          <strong>CCLink 实时通信组件校验未通过（文件损坏或不完整）</strong>
          <span>
            为保障安全，Studio 已拒绝加载该组件。重新下载并通过 SHA-256 校验后即可恢复远程连接。
          </span>
        </div>
        {onRetry && (
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={component.busy}
            onClick={onRetry}
          >
            重新下载并连接
          </button>
        )}
      </div>
    )
  }

  if (failureMessage) {
    return (
      <div className="rd-sdk-notice cclink-tim-notice-error" role="alert">
        <div className="rd-sdk-notice-body">
          <strong>第三方实时通信组件下载失败</strong>
          <span>{failureMessage}。本地免费功能不受影响，可检查网络或代理后重试。</span>
        </div>
        {onRetry && (
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={component.busy}
            onClick={onRetry}
          >
            重试
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="rd-sdk-notice" role="status">
      <div className="rd-sdk-notice-body">
        <strong>首次连接需按需下载第三方实时通信组件（约 1 MB）</strong>
        <span>
          为遵循 GPL-3.0 开源协议，Studio 安装包未内置腾讯 IM SDK（
          <code>@tencentcloud/chat@{status.constrainedVersion}</code>，非 GPL
          开源组件）。下载后将通过 SHA-256 校验并在独立子进程中隔离运行，可随时在「组件管理」卸载。
        </span>
        {!compact && (
          <span className="cclink-tim-meta">
            下载源：npm 官方源（超时自动切 npmmirror 镜像） · 隔离方式：独立子进程 IPC
          </span>
        )}
      </div>
    </div>
  )
}
