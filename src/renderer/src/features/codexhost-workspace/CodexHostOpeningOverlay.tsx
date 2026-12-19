import React, { useState } from 'react'
import type { CodexHostOriginKind } from '@shared/compute-slots'
import { IconClose } from '../../components/common/Icons'
import {
  describeProbeError,
  shortenHomePath,
  type InlineOpenError,
  type MachineProbeState,
  type PendingOpenState,
} from './codexhost-workspace-picker-model'

export function CodexHostOpeningView({
  cleanMachineName,
  homeDir,
  pendingOpen,
  onCancel,
  onClose,
}: {
  cleanMachineName: string
  homeDir?: string
  pendingOpen: PendingOpenState
  onCancel: () => void
  onClose: () => void
}): React.ReactElement {
  const displayPath = shortenHomePath(pendingOpen.path, homeDir)
  return (
    <div className="chs-picker" aria-label="正在打开远程工作空间">
      <div className="chs-picker-header">
        <div className="chs-picker-header-main">
          <strong className="chs-picker-title">打开项目 · {cleanMachineName}</strong>
        </div>
        <button
          type="button"
          className="chs-picker-close"
          onClick={onClose}
          aria-label="取消并关闭"
          title="取消并关闭"
        >
          <IconClose size={14} />
        </button>
      </div>
      <div className="chs-picker-body">
        <div className="cclink-panel-state chs-picker-opening-state" role="status">
          <div className="chs-picker-spinner" aria-hidden="true" />
          <strong>正在打开“{pendingOpen.name}”…</strong>
          <span>
            {cleanMachineName} · {displayPath}
          </span>
          <small>正在连接电脑并确认文件夹内容，请稍候</small>
          {pendingOpen.slow && (
            <small className="chs-picker-slow-hint">
              跨网络连接可能稍慢，你可以继续等待或随时取消
            </small>
          )}
          <button type="button" className="chs-picker-secondary-btn" onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  )
}

export function CodexHostMachineRecoveryCard({
  errorProbe,
  cleanMachineName,
  originKind,
  nowSec,
  onRetry,
  onOpenRemoteDevices,
}: {
  errorProbe: Extract<MachineProbeState, { kind: 'error' }>
  cleanMachineName: string
  originKind: CodexHostOriginKind
  nowSec: number
  onRetry: () => void
  onOpenRemoteDevices: () => void
}): React.ReactElement {
  const [detailOpen, setDetailOpen] = useState(false)
  const info = describeProbeError(errorProbe, cleanMachineName, originKind, nowSec)

  return (
    <div className="chs-picker-body">
      <div className="cclink-panel-state chs-picker-recovery-card" role="alert">
        <strong>{info.recoveryTitle}</strong>
        <span>{info.recoveryDescription}</span>
        <div className="chs-picker-recovery-actions">
          {info.isAuthError ? (
            <button type="button" className="chs-picker-primary-btn" onClick={onOpenRemoteDevices}>
              更新连接
            </button>
          ) : (
            <button
              type="button"
              className="chs-picker-primary-btn"
              disabled={info.rateWaitSec > 0}
              onClick={onRetry}
            >
              {info.rateWaitSec > 0 ? `${info.rateWaitSec} 秒后可重试` : '重试'}
            </button>
          )}
          <button type="button" className="chs-picker-secondary-btn" onClick={onOpenRemoteDevices}>
            ＋ 添加电脑
          </button>
        </div>
        <button
          type="button"
          className="chs-picker-link-btn"
          aria-expanded={detailOpen}
          onClick={() => setDetailOpen((prev) => !prev)}
        >
          {detailOpen ? '收起详情 ▾' : '详情 ▸'}
        </button>
        {detailOpen && <div className="chs-picker-details">{info.detail}</div>}
      </div>
    </div>
  )
}

export function CodexHostOpenErrorAlert({
  openError,
  onBrowse,
  busy,
  onStartOpen,
  onOpenRemoteDevices,
}: {
  onBrowse?: (path: string) => void
  openError: InlineOpenError
  busy: boolean
  onStartOpen: (path: string, name?: string) => void
  onOpenRemoteDevices: () => void
}): React.ReactElement {
  const isAuthError = openError.code === 'AUTH_FAILED' || openError.code === 'LOCAL_TOKEN_REJECTED'

  return (
    <div className="chs-picker-callout bad" role="alert">
      <strong>▲ {openError.title}</strong>
      <span>{openError.body}</span>
      <div className="chs-picker-error-actions">
        <div className="chs-picker-error-buttons">
          {openError.parentDir && openError.parentName && (
            <button
              type="button"
              className="chs-picker-primary-btn compact"
              disabled={busy}
              onClick={() =>
                onStartOpen(
                  openError.parentDir!,
                  openError.parentName === '/' ? '/' : openError.parentName,
                )
              }
            >
              打开上一级文件夹“{openError.parentName}”
            </button>
          )}
          {openError.parentDir && onBrowse && (
            <button
              type="button"
              className="chs-picker-secondary-btn compact"
              disabled={busy}
              onClick={() => onBrowse(openError.parentDir!)}
            >
              查看上一级目录
            </button>
          )}
          {isAuthError && (
            <button
              type="button"
              className="chs-picker-primary-btn compact"
              onClick={onOpenRemoteDevices}
            >
              更新连接
            </button>
          )}
          {openError.retryPath && (
            <button
              type="button"
              className="chs-picker-secondary-btn compact"
              disabled={busy}
              onClick={() => onStartOpen(openError.retryPath!, openError.retryName)}
            >
              重试
            </button>
          )}
        </div>
        <details className="chs-picker-inline-details">
          <summary>详情</summary>
          <code>{openError.detail}</code>
        </details>
      </div>
    </div>
  )
}
