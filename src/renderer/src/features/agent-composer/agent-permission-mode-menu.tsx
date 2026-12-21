import { useRef, useState } from 'react'
import type { PermissionMode } from '../../types'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconCheck, IconChevronDown, IconCircle } from '../../components/common/Icons'
import type { MachineAccessControl } from './use-machine-access'
import { getPermissionModeOption, PERMISSION_MODE_OPTIONS } from './composer-view-model'

export function AgentPermissionModeMenu({
  mode,
  running,
  activeMode,
  compact = false,
  disabled,
  disabledReason,
  onChange,
  open,
  onOpenChange,
  machineAccess,
}: {
  /** Local interactive conversation only. */
  machineAccess?: MachineAccessControl
  compact?: boolean
  mode?: PermissionMode
  running?: boolean
  activeMode?: PermissionMode
  disabled?: boolean
  disabledReason?: string
  onChange?(mode: PermissionMode): void
  open?: boolean
  onOpenChange?(open: boolean): void
}): React.ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  const [localOpen, setLocalOpen] = useState(false)
  const isOpen = open ?? localOpen
  const setOpen = onOpenChange ?? setLocalOpen
  const selected = mode ? getPermissionModeOption(mode) : undefined
  return (
    <div className="agent-composer-menu-wrap" ref={anchorRef}>
      <button
        className="agent-mode-btn"
        data-agent-action="permissionMode"
        onClick={() => setOpen(!isOpen)}
        disabled={disabled}
        title={
          disabledReason ??
          (selected ? `Studio 权限模式（本地与远程共用）: ${selected.label}` : '查看执行权限')
        }
      >
        {compact ? null : <IconCircle size={8} filled color={selected?.color} />}
        <span className="agent-mode-btn-label">
          {running && mode && activeMode !== mode ? '下轮 · ' : compact ? '权限：' : null}
          {machineAccess?.enabled ? '全机 · ' : null}
          {selected?.label ?? '由远端管理'}
        </span>
        <IconChevronDown size={12} />
      </button>
      <FloatingSurface
        anchorRef={anchorRef}
        open={isOpen}
        placement="top-start"
        className="agent-composer-menu agent-permission-options"
        onRequestClose={() => setOpen(false)}
      >
        {!onChange ? (
          <div className="agent-runtime-note">
            执行权限由目标设备管理，当前会话不能更改远端权限。
          </div>
        ) : (
          <div className="agent-composer-menu-title">
            Studio 权限 · {running ? '从下一轮生效' : '本地与远程共用'}
          </div>
        )}
        {onChange &&
          PERMISSION_MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              className={option.value === mode ? 'selected' : ''}
              onClick={() => {
                setOpen(false)
                onChange(option.value)
              }}
            >
              <IconCircle size={8} filled color={option.color} />
              <span>
                <strong>{option.label}</strong>
                <em>{option.description}</em>
              </span>
              {option.value === mode && <IconCheck size={11} />}
            </button>
          ))}
        {machineAccess && (
          <>
            <div className="agent-composer-menu-title">
              {machineAccess.project ? '自动档范围 · 普通本机项目' : '文件范围 · 仅“我的空间”'}
            </div>
            <button
              role="switch"
              disabled={running && machineAccess.project}
              title={running && machineAccess.project ? '请在运行结束后调整文件范围' : undefined}
              aria-checked={machineAccess.enabled}
              data-agent-action="machineAccess"
              className={machineAccess.enabled ? 'selected' : ''}
              onClick={() => {
                setOpen(false)
                machineAccess.onChange(!machineAccess.enabled)
              }}
            >
              <IconCircle size={8} filled color={machineAccess.enabled ? '#f97316' : '#6b7280'} />
              <span>
                <strong>全机访问：{machineAccess.enabled ? '已开启' : '已关闭'}</strong>
                <em>
                  {machineAccess.enabled
                    ? machineAccess.project
                      ? '跨项目读写与联网，保留风险审批。点击恢复原范围'
                      : '可读写全机文件并联网；点击关闭'
                    : machineAccess.project
                      ? '开启后可跨项目读写、删除和联网。AI 可能误判，无法看清脚本内部行为'
                      : '文件工具限“我的空间”；点击开启'}
                </em>
              </span>
              {machineAccess.enabled && <IconCheck size={11} />}
            </button>
          </>
        )}
      </FloatingSurface>
    </div>
  )
}
