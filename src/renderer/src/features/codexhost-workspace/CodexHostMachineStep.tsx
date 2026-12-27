import React, { useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import { IconChevronRight, IconClose, IconMonitor } from '../../components/common/Icons'
import {
  cleanMachineDisplayName,
  describeProbeError,
  formatOriginLabel,
  type MachineProbeState,
} from './codexhost-workspace-picker-model'

export interface CodexHostMachineStepProps {
  machines: CodexHostMachine[] | null
  listError: string | null
  probes: Record<string, MachineProbeState>
  openRemoteRefs: RemoteWorkspaceRef[]
  nowSec: number
  onBack?: () => void
  onClose: () => void
  onSelectMachine: (machineId: string) => void
  onRetryMachine: (machineId: string) => void
  onOpenRemoteDevices: (machineId?: string) => void
}

export function CodexHostMachineStep({
  machines,
  listError,
  probes,
  openRemoteRefs,
  nowSec,
  onBack,
  onClose,
  onSelectMachine,
  onRetryMachine,
  onOpenRemoteDevices,
}: CodexHostMachineStepProps): React.ReactElement {
  const [detailOpen, setDetailOpen] = useState<Record<string, boolean>>({})

  return (
    <div className="chs-picker">
      <div className="chs-picker-header">
        <div className="chs-picker-header-main">
          <div className="chs-picker-nav-row">
            {onBack && (
              <button type="button" className="chs-picker-back" onClick={onBack}>
                ← 返回
              </button>
            )}
            <strong className="chs-picker-title">选择电脑</strong>
          </div>
          {machines !== null && (
            <div className="chs-picker-subtitle">
              <span>选一台已配对的电脑，打开它上面的项目文件夹</span>
            </div>
          )}
        </div>
        <button
          type="button"
          className="chs-picker-close"
          onClick={onClose}
          aria-label="关闭"
          title="关闭"
        >
          <IconClose size={14} />
        </button>
      </div>

      {machines === null ? (
        <div className="cclink-panel-state">正在读取电脑列表…</div>
      ) : machines.length === 0 ? (
        <div className="chs-picker-body">
          <div className="cclink-panel-state chs-picker-empty-state">
            <IconMonitor size={24} />
            <strong>还没有添加 CodexHost 电脑</strong>
            <span>
              在另一台 Mac 的 Studio 开启 CodexHost 远程访问，复制登录链接后在这里添加主机。
            </span>
            <button
              type="button"
              className="chs-picker-primary-btn"
              onClick={() => onOpenRemoteDevices()}
            >
              ＋ 添加电脑
            </button>
          </div>
          {listError && (
            <div className="workspace-open-error" role="alert">
              {listError}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="chs-picker-body">
            <div className="chs-picker-machine-list">
              {machines.map((item) => {
                const hostIcon = (
                  <RemoteHostIcon
                    host={{ transport: 'codexhost', endpointId: item.id }}
                    size={15}
                  />
                )
                const cleanName = cleanMachineDisplayName(item.name)
                const originLabel = formatOriginLabel(item.originKind, 'card')
                const probe = probes[item.id] ?? { kind: 'probing' }
                const openCount = openRemoteRefs.filter(
                  (ref) => ref.transport === 'codexhost' && ref.endpointId === item.id,
                ).length
                const titleAttr = item.name !== cleanName ? item.name : undefined

                if (probe.kind === 'probing' || probe.kind === 'online') {
                  const isOnline = probe.kind === 'online'
                  const subText = isOnline
                    ? `${originLabel} · ${probe.data.projects.length} 个项目${
                        openCount > 0 ? ` · 已打开 ${openCount} 个` : ''
                      }`
                    : originLabel
                  return (
                    <button
                      type="button"
                      key={item.id}
                      className="chs-picker-machine-card clickable"
                      title={titleAttr}
                      onClick={() => onSelectMachine(item.id)}
                    >
                      <div className="chs-picker-machine-top">
                        <span className="chs-picker-machine-name">
                          {hostIcon}
                          <strong>{cleanName}</strong>
                        </span>
                        <span className={`chs-picker-pill ${isOnline ? 'online' : 'warn'}`}>
                          {!isOnline
                            ? '⟳ 正在连接…'
                            : probe.data.filesAvailable
                              ? '● 在线'
                              : '● 在线 · 仅会话'}
                        </span>
                      </div>
                      <div className="chs-picker-machine-sub">
                        <span>{subText}</span>
                        <span className="chs-picker-enter-hint">
                          {isOnline ? '选择项目' : '点击进入'} <IconChevronRight size={12} />
                        </span>
                      </div>
                    </button>
                  )
                }

                const info = describeProbeError(probe, cleanName, item.originKind, nowSec)
                const expanded = Boolean(detailOpen[item.id])

                return (
                  <div key={item.id} className="chs-picker-machine-card" title={titleAttr}>
                    <div className="chs-picker-machine-top">
                      <span className="chs-picker-machine-name">
                        {hostIcon}
                        <strong>{cleanName}</strong>
                      </span>
                      <div className="chs-picker-machine-actions">
                        <span className={`chs-picker-pill ${info.pillTone}`}>{info.pillLabel}</span>
                        {info.isAuthError ? (
                          <button
                            type="button"
                            className="chs-picker-primary-btn compact"
                            onClick={() => onOpenRemoteDevices(item.id)}
                          >
                            更新连接
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="chs-picker-secondary-btn compact"
                            disabled={info.rateWaitSec > 0}
                            onClick={() => onRetryMachine(item.id)}
                          >
                            {info.rateWaitSec > 0 ? `${info.rateWaitSec} 秒后可重试` : '重试'}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="chs-picker-machine-sub">
                      <span>{info.cardReason}</span>
                      <button
                        type="button"
                        className="chs-picker-link-btn"
                        aria-expanded={expanded}
                        onClick={() => setDetailOpen((prev) => ({ ...prev, [item.id]: !expanded }))}
                      >
                        {expanded ? '收起详情 ▾' : '详情 ▸'}
                      </button>
                    </div>
                    {expanded && <div className="chs-picker-details">{info.detail}</div>}
                  </div>
                )
              })}
            </div>
          </div>

          <div className="chs-picker-footer chs-picker-footer-actions">
            <button
              type="button"
              className="chs-picker-secondary-btn compact"
              onClick={() => onOpenRemoteDevices()}
            >
              ＋ 添加电脑
            </button>
            <button
              type="button"
              className="chs-picker-link-btn"
              onClick={() => onOpenRemoteDevices()}
            >
              管理 CodexHost ↗
            </button>
          </div>
        </>
      )}
    </div>
  )
}
