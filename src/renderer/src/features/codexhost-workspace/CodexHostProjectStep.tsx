import React, { useCallback, useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import type { LocalWorkspaceRef, RemoteWorkspaceRef } from '@shared/workspace-ref'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import { IconClose, IconRefresh } from '../../components/common/Icons'
import { CodexHostCloneForm } from './CodexHostCloneForm'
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
  const [cloneTarget, setCloneTarget] = useState<{
    machineId: string
    parent: string
    browsable: boolean
  } | null>(null)
  const [cloneRunning, setCloneRunning] = useState(false)
  const [reload, setReload] = useState<{ path: string } | null>(null)
  const clearReload = useCallback(() => setReload(null), [])
  const clone = cloneTarget?.machineId === machine.id ? cloneTarget : null
  const headerBusy = busy || (!!clone && cloneRunning)

  const projects = probe.kind === 'online' ? probe.data : null
  const headerPill = describeProbePill(probe)
  return (
    <div className="chs-picker">
      <div className="chs-picker-header">
        <div className="chs-picker-header-main">
          <div className="chs-picker-nav-row">
            {isSingleMachine ? (
              onBack && (
                <button
                  type="button"
                  className="chs-picker-back"
                  onClick={onBack}
                  disabled={headerBusy}
                >
                  ← 返回
                </button>
              )
            ) : (
              <button
                type="button"
                className="chs-picker-back"
                disabled={headerBusy}
                onClick={onSwitchMachine}
              >
                ← 换一台电脑
              </button>
            )}
            <strong
              className="chs-picker-title"
              title={machine.name !== cleanMachineName ? machine.name : undefined}
            >
              <RemoteHostIcon host={{ transport: 'codexhost', endpointId: machine.id }} size={15} />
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
            disabled={probe.kind === 'probing' || headerBusy}
            onClick={onRefresh}
            title="刷新项目列表"
            aria-label="刷新项目列表"
          >
            <IconRefresh size={13} />
          </button>
          <button
            type="button"
            className="chs-picker-secondary-btn compact"
            disabled={headerBusy}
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

      {/* Outside the probe states: a dropped connection must not discard a running clone. */}
      {clone && (
        <CodexHostCloneForm
          key={machine.id + ':' + clone.parent}
          machine={machine}
          cleanMachineName={cleanMachineName}
          parent={clone.parent}
          browsable={clone.browsable}
          opening={busy}
          openError={openError}
          onStartOpen={onStartOpen}
          onBack={(attempted) => {
            setCloneTarget(null)
            // Same query, but drops an open error that belonged to the cloned folder.
            onSearchChange(searchQuery)
            // Folders outside the home cannot be listed; the typed path simply stays in place.
            if (attempted && clone.browsable) setReload({ path: clone.parent })
          }}
          onRunningChange={setCloneRunning}
          onOpenRemoteDevices={onOpenRemoteDevices}
        />
      )}
      {probe.kind === 'probing' ? (
        !clone && (
          <div className="chs-picker-body">
            <div className="cclink-panel-state">正在读取“{cleanMachineName}”上的项目列表…</div>
          </div>
        )
      ) : probe.kind === 'error' ? (
        !clone && (
          <CodexHostMachineRecoveryCard
            errorProbe={probe}
            cleanMachineName={cleanMachineName}
            originKind={machine.originKind}
            nowSec={nowSec}
            onRetry={onRefresh}
            onOpenRemoteDevices={onOpenRemoteDevices}
          />
        )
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
          cloning={!!clone}
          reload={reload}
          onReloadHandled={clearReload}
          onStartClone={(parent, browsable) => {
            onSearchChange(searchQuery)
            setCloneTarget({ machineId: machine.id, parent, browsable })
          }}
        />
      )}
    </div>
  )
}
