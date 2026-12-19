import React, { useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import type { LocalWorkspaceRef, RemoteWorkspaceRef } from '@shared/workspace-ref'
import { IconClose, IconRefresh } from '../../components/common/Icons'
import { CodexHostFolderPicker } from './CodexHostFolderPicker'
import { CodexHostMachineRecoveryCard } from './CodexHostOpeningOverlay'
import {
  describeProbePill,
  formatOriginLabel,
  type InlineOpenError,
  type MachineProbeState,
} from './codexhost-workspace-picker-model'

export interface CodexHostProjectStepProps {
  machine: CodexHostMachine
  cleanMachineName: string
  isSingleMachine: boolean
  probe: MachineProbeState
  nowSec: number
  busy: boolean
  searchQuery: string
  openError: InlineOpenError | null
  openKeys: Set<string | null>
  recentRefs: Array<LocalWorkspaceRef | RemoteWorkspaceRef>
  onSearchChange: (value: string) => void
  onStartOpen: (path: string, explicitName?: string) => void
  onRefresh: () => void
  onBack?: () => void
  onSwitchMachine: () => void
  onOpenRemoteDevices: () => void
  onClose: () => void
}

export function CodexHostProjectStep({
  machine,
  cleanMachineName,
  isSingleMachine,
  probe,
  nowSec,
  busy,
  searchQuery,
  openError,
  openKeys,
  recentRefs,
  onSearchChange,
  onStartOpen,
  onRefresh,
  onBack,
  onSwitchMachine,
  onOpenRemoteDevices,
  onClose,
}: CodexHostProjectStepProps): React.ReactElement {
  const [showConnDetails, setShowConnDetails] = useState(false)

  const projects = probe.kind === 'online' ? probe.data : null
  const headerPill = describeProbePill(probe)
  return (
    <div className="chs-picker">
      <div className="chs-picker-header">
        <div className="chs-picker-header-main">
          <div className="chs-picker-nav-row">
            {isSingleMachine ? (
              onBack && (
                <button type="button" className="chs-picker-back" onClick={onBack} disabled={busy}>
                  ← 返回
                </button>
              )
            ) : (
              <button
                type="button"
                className="chs-picker-back"
                disabled={busy}
                onClick={onSwitchMachine}
              >
                ← 换一台电脑
              </button>
            )}
            <strong
              className="chs-picker-title"
              title={machine.name !== cleanMachineName ? machine.name : undefined}
            >
              {cleanMachineName}
            </strong>
            <span className={`chs-picker-pill ${headerPill.tone}`}>{headerPill.label}</span>
          </div>
          <div className="chs-picker-subtitle">
            <span>{formatOriginLabel(machine.originKind, 'header')}</span>
            {projects && (
              <button
                type="button"
                className="chs-picker-link-btn"
                aria-expanded={showConnDetails}
                onClick={() => setShowConnDetails((prev) => !prev)}
              >
                {showConnDetails ? '收起详情 ▾' : '连接详情 ▸'}
              </button>
            )}
          </div>
          {showConnDetails && projects && (
            <div className="chs-picker-details">
              主机名：{projects.hostname} · CodexHost {projects.version}
              {projects.homeDir ? ` · 主目录：${projects.homeDir}` : ''}
              {` · 文件预览：${projects.filesAvailable ? '可用' : '未开启'}`}
            </div>
          )}
        </div>
        <div className="chs-picker-header-actions">
          <button
            type="button"
            className="chs-picker-icon-btn"
            disabled={probe.kind === 'probing' || busy}
            onClick={onRefresh}
            title="刷新项目列表"
            aria-label="刷新项目列表"
          >
            <IconRefresh size={13} />
          </button>
          <button
            type="button"
            className="chs-picker-secondary-btn compact"
            disabled={busy}
            onClick={onOpenRemoteDevices}
          >
            ＋ 添加电脑
          </button>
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
      </div>

      {probe.kind === 'probing' ? (
        <div className="chs-picker-body">
          <div className="cclink-panel-state">正在读取“{cleanMachineName}”上的项目列表…</div>
        </div>
      ) : probe.kind === 'error' ? (
        <CodexHostMachineRecoveryCard
          errorProbe={probe}
          cleanMachineName={cleanMachineName}
          originKind={machine.originKind}
          nowSec={nowSec}
          onRetry={onRefresh}
          onOpenRemoteDevices={onOpenRemoteDevices}
        />
      ) : (
        <CodexHostFolderPicker
          key={machine.id}
          projects={probe.data}
          machine={machine}
          busy={busy}
          searchQuery={searchQuery}
          openError={openError}
          openKeys={openKeys}
          recentRefs={recentRefs}
          onSearchChange={onSearchChange}
          onStartOpen={onStartOpen}
          onClose={onClose}
          onOpenRemoteDevices={onOpenRemoteDevices}
        />
      )}
    </div>
  )
}
