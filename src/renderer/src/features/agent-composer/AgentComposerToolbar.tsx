import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react'
import { AGENT_IMAGE_ACCEPT } from '../agent-conversations/image-attachments'
import { ManagedRuntimeOptions, type RuntimeManagement } from './managed-runtime-options'
import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import type { PermissionMode } from '../../types'
import type { AgentContextCompactionState } from '../../stores/agent-store'
import type { AgentRoleRef, AgentRoleSummary } from '@shared/agent-role'
import { supportsManualCompaction, type AgentRuntimeBinding } from '@shared/agent-runtime'
import {
  IconCheck,
  IconChevronDown,
  IconFile,
  IconPlus,
  IconPaperclip,
  IconRefresh,
  IconRobot,
  IconSparkle,
} from '../../components/common/Icons'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { AgentRoleIcon } from '../agent-roles/agent-role-presentation'
import { AgentPermissionModeMenu } from './agent-permission-mode-menu'
import type { MachineAccessControl } from './use-machine-access'

export type CompactContextUsageTone =
  | 'normal'
  | 'warning'
  | 'critical'
  | 'compacting'
  | 'unreported'

export function resolveCompactContextUsageTone(
  contextUsage: AgentContextUsageSnapshot | null,
  contextCompaction: AgentContextCompactionState,
): CompactContextUsageTone {
  if (contextCompaction.status === 'compacting') return 'compacting'
  if (!contextUsage) return 'unreported'
  const percent = Math.round(contextUsage.percentage)
  if (percent >= 90) return 'critical'
  if (percent >= 70) return 'warning'
  return 'normal'
}

export interface AgentContextUsageControlProps {
  compact?: boolean
  contextUsage: AgentContextUsageSnapshot | null
  contextCompaction: AgentContextCompactionState
  canCompact: boolean
  runtimeBinding?: AgentRuntimeBinding
  onCompactContext?: (instructions: string) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AgentContextUsageControl({
  compact = false,
  contextUsage,
  contextCompaction,
  canCompact,
  runtimeBinding,
  onCompactContext,
  open,
  onOpenChange: setOpen,
}: AgentContextUsageControlProps): ReactElement {
  const [compactInstructions, setCompactInstructions] = useState('')
  const contextRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const contextPercent = Math.round(contextUsage?.percentage ?? 0)
  const clampedPercent = Math.min(100, Math.max(0, contextPercent))
  const compactTone = resolveCompactContextUsageTone(contextUsage, contextCompaction)
  const nonCompactTone = compactTone === 'unreported' ? 'normal' : compactTone
  const contextCategories = [...(contextUsage?.categories ?? [])]
    .filter((category) => category.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 5)

  const compactTitle =
    compactTone === 'compacting'
      ? '正在压缩上下文'
      : contextUsage
        ? compactTone === 'critical'
          ? `上下文即将耗尽 ${contextPercent}% · ${formatTokens(contextUsage.totalTokens)} / ${formatTokens(contextUsage.maxTokens)} tokens，点击可立即压缩`
          : `上下文 ${contextPercent}% · ${formatTokens(contextUsage.totalTokens)} / ${formatTokens(contextUsage.maxTokens)} tokens`
        : '上下文占用将在 Agent 运行后显示'

  return (
    <div className={compact ? 'agent-chat-usage' : 'agent-composer-menu-wrap'} ref={contextRef}>
      <button
        ref={triggerRef}
        type="button"
        className={
          compact
            ? `agent-chat-usage-button ${compactTone}`
            : `agent-context-usage-btn ${nonCompactTone}`
        }
        data-agent-action="contextUsage"
        aria-haspopup="dialog"
        aria-expanded={open}
        style={
          {
            '--agent-context-angle': `${clampedPercent * 3.6}deg`,
          } as CSSProperties
        }
        title={
          compact
            ? compactTitle
            : contextUsage
              ? `上下文 ${contextPercent}% · ${formatTokens(contextUsage.totalTokens)} / ${formatTokens(contextUsage.maxTokens)}`
              : '上下文占用将在 Agent 运行后显示'
        }
        aria-label={contextUsage ? `上下文占用 ${contextPercent}%` : '上下文占用未知'}
        onClick={() => setOpen(!open)}
      >
        {compact ? (
          compactTone === 'compacting' ? (
            <>
              <span className="agent-ctx-pulse-dot" aria-hidden="true" />
              <span className="agent-ctx-bar" aria-hidden="true">
                <span className="agent-ctx-bar-fill" />
              </span>
              <span className="agent-ctx-label-full">正在压缩上下文</span>
              <span className="agent-ctx-label-short">压缩中</span>
            </>
          ) : compactTone === 'unreported' || !contextUsage ? (
            <>
              <span className="agent-ctx-bar" aria-hidden="true" />
              <span className="agent-ctx-label-full">上下文待上报</span>
              <span className="agent-ctx-label-short">待上报</span>
            </>
          ) : compactTone === 'critical' ? (
            <>
              <svg
                className="agent-ctx-warn-icon"
                width="11"
                height="11"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <path d="M8 2.2L14 13H2L8 2.2z" strokeLinejoin="round" />
                <path d="M8 6.5v3M8 11.2v.4" strokeLinecap="round" />
              </svg>
              <span className="agent-ctx-bar" aria-hidden="true">
                <span className="agent-ctx-bar-fill" style={{ width: `${clampedPercent}%` }} />
              </span>
              <span className="agent-ctx-pct">{contextPercent}%</span>
              <span className="agent-ctx-hint">建议压缩</span>
              <IconChevronDown size={10} className="agent-ctx-caret" />
            </>
          ) : (
            <>
              <span className="agent-ctx-bar" aria-hidden="true">
                <span className="agent-ctx-bar-fill" style={{ width: `${clampedPercent}%` }} />
              </span>
              <span className="agent-ctx-pct">{contextPercent}%</span>
              <span className="agent-ctx-sep" aria-hidden="true">
                ·
              </span>
              <span className="agent-ctx-tokens">
                {formatTokens(contextUsage.totalTokens)}/{formatTokens(contextUsage.maxTokens)}
              </span>
              <IconChevronDown size={10} className="agent-ctx-caret" />
            </>
          )
        ) : (
          <span>
            {contextCompaction.status === 'compacting' ? '…' : contextUsage ? contextPercent : '–'}
          </span>
        )}
      </button>
      <FloatingSurface
        anchorRef={contextRef}
        open={open}
        placement="top-end"
        className="agent-composer-menu agent-context-usage-menu align-right"
        role="dialog"
        onRequestClose={() => {
          setOpen(false)
          // Returning focus synchronously also lets an outside pointer press take
          // its normal focus afterwards, without a delayed focus steal.
          triggerRef.current?.focus({ preventScroll: true })
        }}
      >
        <div className="agent-context-usage-heading">
          <span>
            <strong>上下文窗口</strong>
            <em>{contextUsage?.model || '等待 SDK 数据'}</em>
          </span>
          <b>{contextUsage ? `${contextPercent}%` : '未知'}</b>
        </div>

        {contextUsage ? (
          <>
            <div className="agent-context-usage-meter" aria-hidden="true">
              <span style={{ width: `${contextPercent}%` }} />
            </div>
            <div className="agent-context-usage-total">
              <span>{formatTokens(contextUsage.totalTokens)} 已使用</span>
              <span>{formatTokens(contextUsage.maxTokens)} 可用</span>
            </div>
            {contextCategories.length > 0 && (
              <div className="agent-context-category-list">
                {contextCategories.map((category) => (
                  <div key={category.name}>
                    <span>{formatCategoryName(category.name)}</span>
                    <strong>{formatTokens(category.tokens)}</strong>
                  </div>
                ))}
              </div>
            )}
            <div className="agent-context-auto-compact">
              自动压缩
              <strong>
                {contextUsage.isAutoCompactEnabled
                  ? contextUsage.autoCompactThreshold
                    ? `约 ${formatTokens(contextUsage.autoCompactThreshold)}`
                    : '已启用'
                  : '未启用'}
              </strong>
            </div>
          </>
        ) : (
          <div className="agent-context-empty">暂无 SDK 用量数据</div>
        )}

        {contextCompaction.status !== 'idle' && (
          <div className={`agent-context-compact-result ${contextCompaction.status}`}>
            <span>{compactionStatusLabel(contextCompaction)}</span>
            {contextCompaction.preTokens !== null && (
              <strong>
                {formatTokens(contextCompaction.preTokens)}
                {contextCompaction.postTokens !== null
                  ? ` → ${formatTokens(contextCompaction.postTokens)}`
                  : ''}
              </strong>
            )}
          </div>
        )}

        <div className="agent-context-compact-controls">
          <input
            value={compactInstructions}
            onChange={(event) => setCompactInstructions(event.target.value)}
            placeholder="可选：指定要保留的重点"
            maxLength={1000}
            disabled={!onCompactContext || contextCompaction.status === 'compacting'}
          />
          <button
            type="button"
            className="agent-context-compact-btn"
            disabled={!canCompact || contextCompaction.status === 'compacting'}
            onClick={() => onCompactContext?.(compactInstructions)}
          >
            <IconRefresh size={13} />
            <span>
              <strong>
                {contextCompaction.status === 'compacting' ? '正在压缩' : '压缩上下文'}
              </strong>
              <em>
                {canCompact
                  ? '保留当前会话并生成摘要'
                  : runtimeBinding && supportsManualCompaction(runtimeBinding)
                    ? '会话启动后可用'
                    : '当前 Agent 暂不支持手动压缩'}
              </em>
            </span>
          </button>
        </div>
      </FloatingSurface>
    </div>
  )
}

export interface RuntimeOptions {
  label: string
  detail?: string
  compactLabel?: string
  management?: RuntimeManagement
  selector?: {
    label: string
    value: string
    options: Array<{ value: string; label: string; detail?: string; disabled?: boolean }>
    onChange(value: string): void
  }
  action?: { label: string; disabled?: boolean; onInvoke(): void }
  fixedReason?: string
}

export interface AgentComposerToolbarProps {
  compact?: boolean
  renderContextUsage?: boolean
  roleRef?: AgentRoleRef
  roles?: AgentRoleSummary[]
  onRoleChange?: (role: AgentRoleSummary) => void
  readOnly?: boolean
  permissionMode?: PermissionMode
  activePermissionMode?: PermissionMode
  permissionDisabledReason?: string
  machineAccess?: MachineAccessControl
  runtime: RuntimeOptions
  loading: boolean
  contextUsage?: AgentContextUsageSnapshot | null
  contextCompaction?: AgentContextCompactionState
  canCompact?: boolean
  onPermissionModeChange?: (mode: PermissionMode) => void
  onCompactContext?: (instructions: string) => void
  onOpenResourceMenu?: () => void
  onOpenSkillMenu?: () => void
  onAddFiles?: (files: File[]) => void
  onAddImages?: (files: File[]) => void
  imageDisabledReason?: string
  menuRequest?: { menu: 'runtime' | 'permission' | 'context'; nonce: number } | null
  sendButton: ReactNode
}
export const IDLE_COMPACTION: AgentContextCompactionState = {
  status: 'idle',
  trigger: null,
  preTokens: null,
  postTokens: null,
  error: null,
  updatedAt: null,
}
type ComposerMenuName = 'add' | 'role' | 'permission' | 'context' | 'runtime'

export function useComposerMenu(request: AgentComposerToolbarProps['menuRequest']) {
  const [openMenu, setOpenMenu] = useState<ComposerMenuName | null>(null)
  useEffect(() => {
    if (request) setOpenMenu(request.menu)
  }, [request])
  return { openMenu, setOpenMenu }
}

export function AgentComposerToolbarView({
  runtime,
  permissionDisabledReason,
  readOnly,
  imageDisabledReason,
  compact = false,
  renderContextUsage = true,
  roleRef,
  roles = [],
  onRoleChange,
  permissionMode,
  activePermissionMode,
  machineAccess,
  loading,
  contextUsage = null,
  contextCompaction = IDLE_COMPACTION,
  canCompact = false,
  onPermissionModeChange,
  onCompactContext,
  onOpenResourceMenu,
  onOpenSkillMenu,
  onAddImages,
  onAddFiles,

  menu: { openMenu, setOpenMenu },
  sendButton,
}: AgentComposerToolbarProps & { menu: ReturnType<typeof useComposerMenu> }): ReactElement {
  const addRef = useRef<HTMLDivElement>(null)
  const roleRefElement = useRef<HTMLDivElement>(null)
  const runtimeRef = useRef<HTMLDivElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const runtimeOpen = openMenu === 'runtime'
  const selectedRole =
    roles.find((role) => role.roleId === roleRef?.roleId && role.version === roleRef.version) ??
    null
  const contextPercent = Math.round(contextUsage?.percentage ?? 0)
  const { selector, action } = runtime
  const selectedOption = selector?.options.find((o) => o.value === selector.value)
  const toggleMenu = (menu: ComposerMenuName): void => {
    setOpenMenu((current) => (current === menu ? null : menu))
  }

  const roleMenu = (
    <div className="agent-composer-menu-wrap" ref={roleRefElement}>
      <button
        className="agent-mode-btn agent-profile-btn"
        data-agent-action="role"
        onClick={() => toggleMenu('role')}
        title={
          roleRef
            ? `当前角色: ${selectedRole?.label ?? roleRef.roleId}`
            : '当前角色不可用，请先加载角色列表'
        }
        disabled={Boolean(onRoleChange && (loading || !roleRef || roles.length === 0))}
      >
        {selectedRole ? (
          <AgentRoleIcon icon={selectedRole.icon} size={14} />
        ) : (
          <IconRobot size={13} />
        )}
        <span>{selectedRole?.label ?? '角色不可用'}</span>
        <IconChevronDown size={12} />
      </button>
      <FloatingSurface
        anchorRef={roleRefElement}
        open={openMenu === 'role'}
        placement="top-start"
        className="agent-composer-menu agent-profile-menu"
        onRequestClose={() => setOpenMenu(null)}
      >
        <div className="agent-composer-menu-title">选择角色</div>
        {!onRoleChange && <div className="agent-runtime-note">当前会话不支持切换角色</div>}
        {roles.map((role) => {
          const selected = role.roleId === roleRef?.roleId && role.version === roleRef?.version
          return (
            <button
              key={`${role.roleId}@${role.version}`}
              className={selected ? 'selected' : ''}
              onClick={() => {
                setOpenMenu(null)
                if (!selected) onRoleChange?.(role)
              }}
            >
              <span className="agent-profile-avatar">
                <AgentRoleIcon icon={role.icon} size={16} />
              </span>
              <span>
                <strong>{role.label}</strong>
                <em>{role.description}</em>
                {role.disclaimer && <small>{role.disclaimer}</small>}
              </span>
              {selected && <IconCheck size={11} />}
            </button>
          )
        })}
      </FloatingSurface>
    </div>
  )
  const permissionMenu = readOnly ? (
    <span className="agent-mode-btn-label" title="仅根据所选资料和提问回答，不调用工具">
      只读问答
    </span>
  ) : (
    <AgentPermissionModeMenu
      compact={compact}
      mode={permissionMode}
      machineAccess={machineAccess}
      running={loading || !!activePermissionMode}
      activeMode={activePermissionMode}
      disabled={Boolean(permissionDisabledReason)}
      disabledReason={permissionDisabledReason}
      onChange={onPermissionModeChange}
      open={openMenu === 'permission'}
      onOpenChange={(open) => setOpenMenu(open ? 'permission' : null)}
    />
  )

  return (
    <div className="agent-composer-toolbar">
      {!compact && contextUsage && (
        <span className="agent-conversation-usage">
          {`上下文已用 ${contextPercent}% · ${formatTokens(contextUsage.totalTokens)} / ${formatTokens(contextUsage.maxTokens)} tokens`}
        </span>
      )}
      <div className="agent-composer-tools">
        <div className="agent-composer-menu-wrap" ref={addRef}>
          <input
            ref={imageInputRef}
            type="file"
            accept={onAddFiles ? undefined : AGENT_IMAGE_ACCEPT}
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              event.target.value = ''
              if (!files.length) return
              if (onAddFiles) onAddFiles(files)
              else if (!imageDisabledReason) onAddImages?.(files)
            }}
          />
          <button
            className="agent-composer-icon-btn"
            data-agent-action="addContext"
            title="添加上下文"
            onClick={() => toggleMenu('add')}
          >
            {compact ? <IconPaperclip size={14} /> : <IconPlus size={16} />}
          </button>
          <FloatingSurface
            anchorRef={addRef}
            open={openMenu === 'add'}
            placement="top-start"
            className="agent-composer-menu compact"
            onRequestClose={() => setOpenMenu(null)}
          >
            <button
              disabled={!onAddFiles && (!onAddImages || !!imageDisabledReason)}
              onClick={() => {
                setOpenMenu(null)
                if (onAddFiles || !imageDisabledReason) imageInputRef.current?.click()
              }}
            >
              <IconFile size={13} />
              <span>
                <strong>{onAddFiles ? '添加文件或图片' : '添加图片'}</strong>
                <em>
                  {onAddFiles
                    ? '仅用于本条消息 · 可拖入或粘贴'
                    : (imageDisabledReason ??
                      (onAddImages ? 'PNG、JPEG、GIF 或 WebP' : '当前会话不支持添加图片'))}
                </em>
              </span>
            </button>
            <button
              disabled={!onOpenResourceMenu}
              onClick={() => {
                setOpenMenu(null)
                onOpenResourceMenu?.()
              }}
            >
              <IconFile size={13} />
              <span>
                <strong>挂资源</strong>
                <em>{onOpenResourceMenu ? '@ 文件、Tab 或项目资源' : '当前会话不支持挂资源'}</em>
              </span>
            </button>
            <button
              disabled={!onOpenSkillMenu}
              onClick={() => {
                setOpenMenu(null)
                onOpenSkillMenu?.()
              }}
            >
              <IconSparkle size={13} />
              <span>
                <strong>挂技能</strong>
                <em>{onOpenSkillMenu ? '/ Skill 工作流' : '当前会话不支持挂技能'}</em>
              </span>
            </button>
          </FloatingSurface>
        </div>

        {!compact && (
          <>
            {roleMenu}
            {permissionMenu}
          </>
        )}
      </div>

      <div className="agent-composer-tools">
        {renderContextUsage ? (
          <AgentContextUsageControl
            compact={compact}
            contextUsage={contextUsage}
            contextCompaction={contextCompaction}
            canCompact={canCompact}
            runtimeBinding={runtime.management?.runtimeBinding}
            onCompactContext={onCompactContext}
            open={openMenu === 'context'}
            onOpenChange={(next) => setOpenMenu(next ? 'context' : null)}
          />
        ) : null}

        <div className="agent-composer-menu-wrap" ref={runtimeRef}>
          <button
            className="agent-model-btn"
            data-agent-action="runtime"
            title="运行环境"
            onClick={() => toggleMenu('runtime')}
          >
            <span className="agent-runtime-label">
              {selectedOption?.label ??
                (compact ? runtime.compactLabel : undefined) ??
                runtime.label}
            </span>
            {!compact && runtime.detail && <span>{runtime.detail}</span>}
            <IconChevronDown size={12} />
          </button>
          <FloatingSurface
            anchorRef={runtimeRef}
            open={runtimeOpen}
            placement="top-end"
            className="agent-composer-menu agent-runtime-menu align-right"
            onRequestClose={() => setOpenMenu(null)}
          >
            {runtimeOpen &&
              (runtime.management ? (
                <ManagedRuntimeOptions
                  runtimeLabel={runtime.label}
                  management={runtime.management}
                  close={() => setOpenMenu(null)}
                />
              ) : selector ? (
                <RuntimeChoices
                  selector={selector}
                  action={action}
                  close={() => setOpenMenu(null)}
                />
              ) : (
                <div className="agent-runtime-note">
                  {runtime.fixedReason ?? '当前会话的运行环境已固定'}
                </div>
              ))}
          </FloatingSurface>
        </div>
        {compact && (
          <>
            {permissionMenu}
            {roleMenu}
          </>
        )}
        <span className="agent-composer-send-slot">{sendButton}</span>
      </div>
    </div>
  )
}

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}m`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(Math.round(tokens))
}

function formatCategoryName(name: string): string {
  const labels: Record<string, string> = {
    system_prompt: '系统提示',
    systemPrompt: '系统提示',
    tools: '工具定义',
    messages: '会话消息',
    mcp_tools: 'MCP 工具',
    memory_files: '项目记忆',
  }
  return labels[name] ?? name.replaceAll('_', ' ')
}

function compactionStatusLabel(state: AgentContextCompactionState): string {
  if (state.status === 'compacting') return '正在压缩上下文'
  if (state.status === 'failed') return state.error || '压缩失败'
  return state.trigger === 'auto' ? 'SDK 已自动压缩' : '上下文已压缩'
}

function RuntimeChoices({
  selector,
  action,
  close,
}: {
  selector: NonNullable<RuntimeOptions['selector']>
  action?: RuntimeOptions['action']
  close(): void
}) {
  const unavailable = selector.options.filter((option) => option.disabled)
  const renderOption = (
    option: NonNullable<RuntimeOptions['selector']>['options'][number],
  ): ReactElement => (
    <button
      key={option.value}
      type="button"
      className={option.value === selector.value ? 'selected' : ''}
      data-runtime-option={option.value}
      disabled={option.disabled}
      title={option.detail ?? option.label}
      onClick={() => {
        close()
        selector.onChange(option.value)
      }}
    >
      <IconRobot size={13} />
      <span>
        <strong>{option.label}</strong>
        {option.detail && <em>{option.detail}</em>}
      </span>
      {option.value === selector.value && <IconCheck size={11} />}
    </button>
  )
  return (
    <>
      {' '}
      <div className="agent-composer-menu-title">{selector.label}</div>
      {selector.options.filter((option) => !option.disabled).map(renderOption)}
      {action && (
        <button type="button" disabled={action.disabled} onClick={action.onInvoke}>
          <IconRefresh size={13} />
          <span>
            <strong>{action.label}</strong>
          </span>
        </button>
      )}
      {unavailable.length > 0 && (
        <>
          <div className="agent-composer-menu-title">暂不可用</div>
          {unavailable.map(renderOption)}
        </>
      )}
    </>
  )
}
