import React, { useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import {
  remoteWorkspaceRef,
  workspaceRefKey,
  workspaceRefLabel,
  type LocalWorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import {
  IconClose,
  IconFolder,
  IconProjects,
  IconRefresh,
  IconSearch,
} from '../../components/common/Icons'
import { CodexHostDirectoryDialog } from './CodexHostDirectoryDialog'
import { CodexHostMachineRecoveryCard, CodexHostOpenErrorAlert } from './CodexHostOpeningOverlay'
import {
  describeProbePill,
  expandHomePath,
  formatOriginLabel,
  shortenHomePath,
  type InlineOpenError,
  type MachineProbeState,
} from './codexhost-workspace-picker-model'

const MAX_RECENT_MACHINE_ITEMS = 5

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
  const [browsing, setBrowsing] = useState(false)

  const projects = probe.kind === 'online' ? probe.data : null
  const headerPill = describeProbePill(probe)
  const trimmedSearch = searchQuery.trim()
  const normalizedQuery = trimmedSearch.toLowerCase()
  const isDirectPathQuery = trimmedSearch.startsWith('/') || trimmedSearch.startsWith('~/')
  const expandedDirectPath = isDirectPathQuery
    ? expandHomePath(trimmedSearch, projects?.homeDir)
    : ''

  const recentMachineItems = recentRefs
    .filter(
      (ref): ref is RemoteWorkspaceRef =>
        ref.kind === 'remote' && ref.transport === 'codexhost' && ref.endpointId === machine.id,
    )
    .slice(0, MAX_RECENT_MACHINE_ITEMS)

  const matchesQuery = (name: string, fullPath: string): boolean => {
    if (!normalizedQuery) return true
    const shortPath = shortenHomePath(fullPath, projects?.homeDir).toLowerCase()
    return (
      name.toLowerCase().includes(normalizedQuery) ||
      fullPath.toLowerCase().includes(normalizedQuery) ||
      shortPath.includes(normalizedQuery)
    )
  }

  const filteredRecentItems = recentMachineItems.filter((ref) =>
    matchesQuery(workspaceRefLabel(ref), ref.path),
  )
  const filteredProjects = (projects?.projects ?? []).filter((project) =>
    matchesQuery(project.name, project.path),
  )

  const canBrowseLocal =
    machine.originKind === 'loopback' &&
    Boolean(projects?.homeDir) &&
    Boolean(projects?.filesAvailable)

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
        <>
          <div className="chs-picker-search-bar">
            <div className="chs-picker-search-wrap">
              <IconSearch size={13} className="chs-picker-search-icon" />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => onSearchChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && isDirectPathQuery) {
                    event.preventDefault()
                    onStartOpen(expandedDirectPath)
                  } else if (event.key === 'Escape' && searchQuery) {
                    event.preventDefault()
                    event.stopPropagation()
                    onSearchChange('')
                  }
                }}
                placeholder="搜索项目名，或粘贴文件夹路径（如 ~/work/项目）"
                aria-label="搜索项目名或粘贴路径"
                disabled={busy}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="chs-picker-search-clear"
                  onClick={() => onSearchChange('')}
                  aria-label="清空搜索"
                >
                  ✕
                </button>
              )}
            </div>
            {canBrowseLocal && (
              <button
                type="button"
                className="chs-picker-secondary-btn compact"
                disabled={busy}
                onClick={() => setBrowsing(true)}
              >
                浏览目录…
              </button>
            )}
          </div>

          <div className="chs-picker-body">
            {projects && !projects.filesAvailable && (
              <div className="chs-picker-callout warn">
                <strong>这台电脑暂未开启文件预览服务</strong>
                <span>打开后无法直接浏览文件树，但仍可在右侧会话中让 AI 查看和修改代码。</span>
              </div>
            )}

            {openError && (
              <CodexHostOpenErrorAlert
                openError={openError}
                busy={busy}
                onStartOpen={onStartOpen}
                onOpenRemoteDevices={onOpenRemoteDevices}
              />
            )}

            {isDirectPathQuery && !openError && (
              <button
                type="button"
                className="chs-picker-row direct-path"
                disabled={busy}
                onClick={() => onStartOpen(expandedDirectPath)}
              >
                <IconFolder size={15} />
                <span className="chs-picker-row-main">
                  <strong>打开这个路径：{expandedDirectPath}</strong>
                  <small>按回车或点击立即检查并打开此文件夹</small>
                </span>
                <em className="chs-picker-tag">打开 ↵</em>
              </button>
            )}

            {filteredRecentItems.length > 0 && (
              <div className="chs-picker-section">
                <div className="workspace-open-section-title">最近在 Studio 打开</div>
                <div className="chs-picker-list">
                  {filteredRecentItems.map((ref) => {
                    const key = workspaceRefKey(ref)!
                    const label = workspaceRefLabel(ref)
                    return (
                      <button
                        type="button"
                        key={key}
                        className="chs-picker-row"
                        disabled={busy}
                        title={ref.path}
                        onClick={() => onStartOpen(ref.path, label)}
                      >
                        <IconFolder size={14} />
                        <span className="chs-picker-row-main">
                          <strong>{label}</strong>
                          <small>{shortenHomePath(ref.path, projects?.homeDir)}</small>
                        </span>
                        {openKeys.has(key) && <em className="chs-picker-tag">已打开</em>}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {!(isDirectPathQuery && filteredProjects.length === 0) && (
              <div className="chs-picker-section">
                <div className="workspace-open-section-title">
                  这台电脑上的项目
                  {projects && projects.projects.length > 0 ? `（${filteredProjects.length}）` : ''}
                </div>
                {projects && projects.projects.length === 0 ? (
                  <div className="chs-picker-callout">
                    <strong>这台电脑的 CodexHost 还没有记录过项目</strong>
                    <span>
                      {canBrowseLocal
                        ? '可以在上方粘贴文件夹路径，或点「浏览目录…」选择。'
                        : '可以在上方粘贴文件夹路径打开。'}
                    </span>
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div className="chs-picker-callout">
                    <span>没有匹配“{trimmedSearch}”的项目。也可以直接粘贴文件夹路径打开。</span>
                  </div>
                ) : (
                  <div className="chs-picker-list">
                    {filteredProjects.map((project) => {
                      const key = workspaceRefKey(
                        remoteWorkspaceRef(
                          {
                            endpointId: machine.id,
                            workspaceId: project.path,
                            path: project.path,
                          },
                          'codexhost',
                        ),
                      )
                      return (
                        <button
                          type="button"
                          key={project.path}
                          className="chs-picker-row"
                          disabled={busy}
                          title={project.path}
                          onClick={() => onStartOpen(project.path, project.name)}
                        >
                          <IconProjects size={14} />
                          <span className="chs-picker-row-main">
                            <strong>{project.name}</strong>
                            <small>{shortenHomePath(project.path, projects?.homeDir)}</small>
                          </span>
                          {key && openKeys.has(key) && <em className="chs-picker-tag">已打开</em>}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {browsing && projects?.homeDir && (
              <CodexHostDirectoryDialog
                machineId={machine.id}
                home={projects.homeDir}
                onClose={() => setBrowsing(false)}
                onSelect={(selectedPath) => {
                  setBrowsing(false)
                  onStartOpen(selectedPath)
                }}
              />
            )}
          </div>

          <div className="chs-picker-footer">
            <span>打开后将加入顶部栏：可浏览和搜索文件，改代码交给那台电脑上的 AI。</span>
          </div>
        </>
      )}
    </div>
  )
}
