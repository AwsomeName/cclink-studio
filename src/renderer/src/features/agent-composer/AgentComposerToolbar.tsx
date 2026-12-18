import { HandoffMenu } from './HandoffMenu'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react'
import { AGENT_IMAGE_ACCEPT } from '../agent-conversations/image-attachments'
import type { AppSettings, ClaudeCodeStatus } from '@shared/ipc/settings'
import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import type { PermissionMode } from '../../types'
import { useAgentStore, type AgentContextCompactionState } from '../../stores/agent-store'
import type { AgentRoleRef, AgentRoleSummary } from '@shared/agent-role'
import { supportsManualCompaction, type AgentRuntimeBinding } from '@shared/agent-runtime'
import { CODEX_DIAGNOSTIC_LABELS, type CodexRuntimeDiagnostic } from '@shared/codex-runtime'
import {
  IconCheck,
  IconChevronDown,
  IconFile,
  IconPlus,
  IconPaperclip,
  IconRefresh,
  IconRobot,
  IconSettings,
  IconSparkle,
} from '../../components/common/Icons'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'
import { runtimeQuotaLine } from '../runtime-quota/quota-view'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  getClaudeCodeSourceLabel,
  getClaudeCodeStatusDetail,
  getClaudeCodeStatusLabel,
  getRuntimeDetail,
  getRuntimeLabel,
} from './composer-view-model'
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
  runtimeBinding: AgentRuntimeBinding
  onCompactContext: (instructions: string) => void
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
            disabled={contextCompaction.status === 'compacting'}
          />
          <button
            type="button"
            className="agent-context-compact-btn"
            disabled={!canCompact || contextCompaction.status === 'compacting'}
            onClick={() => onCompactContext(compactInstructions)}
          >
            <IconRefresh size={13} />
            <span>
              <strong>
                {contextCompaction.status === 'compacting' ? '正在压缩' : '压缩上下文'}
              </strong>
              <em>
                {canCompact
                  ? '保留当前会话并生成摘要'
                  : supportsManualCompaction(runtimeBinding)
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

export interface AgentComposerToolbarProps {
  conversationId?: string
  compact?: boolean
  renderContextUsage?: boolean
  roleRef?: AgentRoleRef
  roles?: AgentRoleSummary[]
  onRoleChange?: (role: AgentRoleSummary) => void
  permissionMode: PermissionMode
  machineAccess?: MachineAccessControl
  settings: AppSettings
  runtimeBinding: AgentRuntimeBinding
  canChangeRuntime: boolean
  onRuntimeChange: (binding: AgentRuntimeBinding) => void
  loading: boolean
  canSend: boolean
  contextUsage: AgentContextUsageSnapshot | null
  contextCompaction: AgentContextCompactionState
  canCompact: boolean
  onPermissionModeChange: (mode: PermissionMode) => void
  onCompactContext: (instructions: string) => void
  onOpenResourceMenu: () => void
  onOpenSkillMenu: () => void
  onAddImages: (files: File[]) => void
  onOpenSettings: () => void
  /** “/” 命令请求打开工具栏菜单；nonce 变化即打开一次。 */
  menuRequest?: { menu: 'runtime' | 'permission' | 'context'; nonce: number } | null
  sendButton: ReactNode
}

type ComposerMenuName = 'add' | 'role' | 'permission' | 'context' | 'runtime'

export function useComposerMenu(request: AgentComposerToolbarProps['menuRequest']) {
  const [openMenu, setOpenMenu] = useState<ComposerMenuName | null>(null)
  useEffect(() => {
    if (request) setOpenMenu(request.menu)
  }, [request])
  return { openMenu, setOpenMenu }
}

export function AgentComposerToolbar(props: AgentComposerToolbarProps): ReactElement {
  const menu = useComposerMenu(props.menuRequest)
  return <AgentComposerToolbarView {...props} menu={menu} />
}

export function AgentComposerToolbarView({
  conversationId,
  compact = false,
  renderContextUsage = true,
  roleRef,
  roles = [],
  onRoleChange,
  permissionMode,
  machineAccess,
  settings,
  runtimeBinding,
  canChangeRuntime,
  onRuntimeChange,
  loading,
  contextUsage,
  contextCompaction,
  canCompact,
  onPermissionModeChange,
  onCompactContext,
  onOpenResourceMenu,
  onOpenSkillMenu,
  onAddImages,
  onOpenSettings,
  menu: { openMenu, setOpenMenu },
  sendButton,
}: AgentComposerToolbarProps & { menu: ReturnType<typeof useComposerMenu> }): ReactElement {
  const [claudeStatus, setClaudeStatus] = useState<ClaudeCodeStatus | null>(null)
  const [detectingClaude, setDetectingClaude] = useState(false)
  const [claudeError, setClaudeError] = useState<string | null>(null)
  const [codexDiagnostic, setCodexDiagnostic] = useState<CodexRuntimeDiagnostic | null>(null)
  // Cached quota only: opening the runtime menu never probes.
  const quotaBoard = useRuntimeQuotaStore((s) => s.board)
  const codexQuota = runtimeQuotaLine(quotaBoard, 'codex', Date.now())
  const [codexDetecting, setCodexDetecting] = useState(false)
  const [codexDiagnosticError, setCodexDiagnosticError] = useState<string | null>(null)
  const addRef = useRef<HTMLDivElement>(null)
  const roleRefElement = useRef<HTMLDivElement>(null)
  const runtimeRef = useRef<HTMLDivElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const runtimeOpen = openMenu === 'runtime'
  const relay = useAgentStore((s) =>
    conversationId ? s.conversations[conversationId]?.handoff?.remote : undefined,
  )
  const remote = useAgentStore((s) =>
    conversationId ? s.conversations[conversationId]?.remoteReview : undefined,
  )
  const selectedRole =
    roles.find((role) => role.roleId === roleRef?.roleId && role.version === roleRef.version) ??
    null
  const runtimeLabel =
    runtimeBinding.kind === 'codex'
      ? 'Codex'
      : runtimeBinding.kind === 'acp'
        ? runtimeBinding.implementationId === 'agy'
          ? 'Antigravity（agy）'
          : 'Codex ACP（已停用）'
        : runtimeBinding.kind === 'claude-local'
          ? '本机 Claude'
          : settings.provider === 'glm'
            ? 'GLM'
            : getRuntimeLabel(settings)
  const runtimeDetail =
    runtimeBinding.kind === 'codex'
      ? '本机 Codex'
      : runtimeBinding.kind === 'acp'
        ? runtimeBinding.implementationId === 'agy'
          ? 'Bot 纯文本步骤'
          : '已停用'
        : runtimeBinding.kind === 'claude-local'
          ? '我的登录'
          : settings.provider === 'glm'
            ? settings.modelName
            : getRuntimeDetail(settings)
  const claudeStatusLabel = getClaudeCodeStatusLabel(claudeStatus)
  const claudeStatusDetail = getClaudeCodeStatusDetail(claudeStatus)
  const contextPercent = Math.round(contextUsage?.percentage ?? 0)

  const detectClaudeCode = async (): Promise<void> => {
    setDetectingClaude(true)
    setClaudeError(null)
    try {
      const result = await window.cclinkStudio.settings.detectClaudeCode()
      if (result.success && result.status) {
        setClaudeStatus(result.status)
        return
      }
      setClaudeError(result.error ?? '检测失败')
    } catch (error) {
      setClaudeError(error instanceof Error ? error.message : String(error))
    } finally {
      setDetectingClaude(false)
    }
  }

  useEffect(() => {
    if (!runtimeOpen || runtimeBinding.kind !== 'claude-code' || claudeStatus || detectingClaude)
      return
    void detectClaudeCode()
  }, [runtimeOpen, runtimeBinding.kind, claudeStatus, detectingClaude])

  const toggleMenu = (menu: ComposerMenuName): void => {
    setOpenMenu((current) => (current === menu ? null : menu))
  }

  const roleMenu = onRoleChange && (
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
        disabled={loading || !roleRef || roles.length === 0}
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
        {roles.map((role) => {
          const selected = role.roleId === roleRef?.roleId && role.version === roleRef?.version
          return (
            <button
              key={`${role.roleId}@${role.version}`}
              className={selected ? 'selected' : ''}
              onClick={() => {
                setOpenMenu(null)
                if (!selected) onRoleChange(role)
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
  const permissionMenu = (
    <AgentPermissionModeMenu
      compact={compact}
      mode={permissionMode}
      machineAccess={machineAccess}
      disabled={loading}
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
            accept={AGENT_IMAGE_ACCEPT}
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              event.target.value = ''
              if (files.length > 0) onAddImages(files)
            }}
          />
          <button
            className="agent-composer-icon-btn"
            data-agent-action="addContext"
            title="添加上下文"
            onClick={() => toggleMenu('add')}
            disabled={loading}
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
              onClick={() => {
                setOpenMenu(null)
                imageInputRef.current?.click()
              }}
            >
              <IconFile size={13} />
              <span>
                <strong>添加图片</strong>
                <em>PNG、JPEG、GIF 或 WebP</em>
              </span>
            </button>
            <button
              onClick={() => {
                setOpenMenu(null)
                onOpenResourceMenu()
              }}
            >
              <IconFile size={13} />
              <span>
                <strong>挂资源</strong>
                <em>@ 文件、Tab 或项目资源</em>
              </span>
            </button>
            <button
              onClick={() => {
                setOpenMenu(null)
                onOpenSkillMenu()
              }}
            >
              <IconSparkle size={13} />
              <span>
                <strong>挂技能</strong>
                <em>/ Skill 工作流</em>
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
            runtimeBinding={runtimeBinding}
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
              {relay?.active || remote?.automatic
                ? 'CodexHost'
                : compact && runtimeBinding.kind === 'codex'
                  ? runtimeDetail
                  : runtimeLabel}
            </span>
            {!compact && (
              <span>
                {relay?.active
                  ? relay.machine.name
                  : remote?.automatic
                    ? remote.name
                    : runtimeDetail}
              </span>
            )}
            <IconChevronDown size={12} />
          </button>
          <FloatingSurface
            anchorRef={runtimeRef}
            open={runtimeOpen}
            placement="top-end"
            className="agent-composer-menu agent-runtime-menu align-right"
            onRequestClose={() => setOpenMenu(null)}
          >
            {conversationId &&
            ordinaryAgentChat(conversationId) &&
            runtimeBinding.kind !== 'acp' ? (
              <HandoffMenu
                key={conversationId}
                id={conversationId}
                settings={settings}
                close={() => setOpenMenu(null)}
                quota={codexQuota?.text}
              />
            ) : (
              <>
                <div className="agent-composer-menu-title">运行环境</div>
                <div className="agent-runtime-note">
                  {canChangeRuntime
                    ? '可以选择 Agent；首次启动失败且未建立模型会话时，也可重选。'
                    : '当前会话暂不能切换 Agent。已有模型会话或正在运行时，请新建会话。'}
                </div>
                <button
                  className={runtimeBinding.kind === 'codex' ? 'selected' : ''}
                  disabled={!canChangeRuntime}
                  onClick={() => {
                    onRuntimeChange({ kind: 'codex' })
                    setOpenMenu(null)
                  }}
                >
                  <IconRobot size={13} />
                  <span>
                    <strong>Codex（默认）</strong>
                    <em>使用本机 Codex 的 ChatGPT 登录</em>
                    {codexQuota && (
                      <em className={`agent-runtime-quota rq-level-${codexQuota.level}`}>
                        额度：{codexQuota.text}
                      </em>
                    )}
                  </span>
                  {runtimeBinding.kind === 'codex' && <IconCheck size={11} />}
                </button>
                <button
                  className={runtimeBinding.kind === 'claude-code' ? 'selected' : ''}
                  disabled={!canChangeRuntime}
                  onClick={() => {
                    onRuntimeChange({ kind: 'claude-code' })
                    setOpenMenu(null)
                  }}
                >
                  <IconRobot size={13} />
                  <span>
                    <strong>Claude（Studio Key）</strong>
                    <em>使用 Studio 配置的 API Key，与本机登录隔离</em>
                  </span>
                  {runtimeBinding.kind === 'claude-code' && <IconCheck size={11} />}
                </button>
                <button
                  className={runtimeBinding.kind === 'claude-local' ? 'selected' : ''}
                  disabled={!canChangeRuntime}
                  onClick={() => {
                    onRuntimeChange({ kind: 'claude-local' })
                    setOpenMenu(null)
                  }}
                >
                  <IconRobot size={13} />
                  <span>
                    <strong>本机 Claude（我的登录）</strong>
                    <em>使用本机 Claude Code 自己的登录（含订阅），不使用 Studio Key</em>
                  </span>
                  {runtimeBinding.kind === 'claude-local' && <IconCheck size={11} />}
                </button>
              </>
            )}
            <button
              type="button"
              className="agent-runtime-quota-link"
              onClick={() => {
                setOpenMenu(null)
                useAppPageStore.getState().openSettings('compute-slots')
              }}
            >
              <span>
                <strong>全部运行时额度 ↗</strong>
                <em>只显示上次检查的结果，打开菜单不会检查额度</em>
              </span>
            </button>
            <div className="agent-runtime-card">
              <IconRobot size={14} />
              <span>
                <strong>{runtimeLabel}</strong>
                <em>
                  {runtimeBinding.kind === 'codex'
                    ? '使用本机 Codex 的 ChatGPT 文件登录，不回退到 API Key'
                    : runtimeBinding.kind === 'acp'
                      ? runtimeBinding.implementationId === 'agy'
                        ? '由 Bot 派出的纯文本步骤使用，登录由本机 agy 管理'
                        : 'Codex ACP 已停用；切换到 Codex 或 Claude Code 后从新会话继续，历史保留'
                      : runtimeBinding.kind === 'claude-local'
                        ? '使用本机 Claude Code 自己的登录；Studio 不读取其凭证'
                        : '仅使用 Studio 配置的 API Key，与本机 Claude 登录隔离'}
                </em>
              </span>
            </div>
            {runtimeBinding.kind === 'claude-code' ? (
              <div
                className={`agent-runtime-status ${claudeStatus?.installed ? 'ready' : 'warning'}`}
              >
                <span className="agent-runtime-status-dot" />
                <span>
                  <strong>{detectingClaude ? '检测中' : claudeStatusLabel}</strong>
                  <em title={claudeError ?? claudeStatusDetail}>
                    {claudeError ?? claudeStatusDetail}
                  </em>
                </span>
                <button
                  className="agent-runtime-refresh"
                  onClick={() => void detectClaudeCode()}
                  disabled={detectingClaude}
                  title="重新检测 Claude Code"
                >
                  <IconRefresh size={12} />
                </button>
              </div>
            ) : (
              <div className="agent-runtime-status ready">
                <span className="agent-runtime-status-dot" />
                <span>
                  <strong>按需启动</strong>
                  <em>
                    {runtimeBinding.kind === 'codex'
                      ? '自动查找本机 Codex CLI 或桌面端附带的 CLI'
                      : runtimeBinding.kind === 'acp' && runtimeBinding.implementationId === 'agy'
                        ? '在空的独立工作区里启动 agy acp'
                        : runtimeBinding.kind === 'claude-local'
                          ? '自动查找本机 Claude Code 或桌面版附带的 CLI'
                          : '已停用，请切换到 Codex 或 Claude Code'}
                  </em>
                </span>
              </div>
            )}
            <div className="agent-runtime-facts">
              <span>
                <strong>
                  {runtimeBinding.kind === 'codex'
                    ? '本机安装'
                    : runtimeBinding.kind === 'acp'
                      ? runtimeBinding.implementationId === 'agy'
                        ? '本机 agy'
                        : '已停用'
                      : runtimeBinding.kind === 'claude-local'
                        ? '本机安装'
                        : getClaudeCodeSourceLabel(claudeStatus?.source ?? null)}
                </strong>
                <em>来源</em>
              </span>
              <span>
                <strong>仅统计</strong>
                <em>费用策略</em>
              </span>
            </div>
            <button
              disabled={codexDetecting}
              onClick={async () => {
                setCodexDetecting(true)
                setCodexDiagnosticError(null)
                try {
                  setCodexDiagnostic(await window.cclinkStudio.diagnostics.probeCodex())
                } catch {
                  setCodexDiagnosticError('Codex 诊断采集失败，请复制诊断日志查看。')
                } finally {
                  setCodexDetecting(false)
                }
              }}
            >
              <IconRefresh size={13} />
              <span>
                <strong>{codexDetecting ? '正在检测本机 Codex…' : '检测本机 Codex'}</strong>
                <em>检查安装、启动和本地登录，不发送模型请求</em>
              </span>
            </button>
            {(codexDiagnostic || codexDiagnosticError) && (
              <div
                className={`agent-runtime-status agent-runtime-diagnostic ${codexDiagnostic?.state === 'ready' ? 'ready' : 'warning'}`}
                role="status"
              >
                <span className="agent-runtime-status-dot" />
                <span>
                  <strong>
                    本机 Codex：
                    {codexDiagnosticError ??
                      (codexDiagnostic && CODEX_DIAGNOSTIC_LABELS[codexDiagnostic.state])}
                  </strong>
                  {codexDiagnostic && !codexDiagnosticError && (
                    <em>
                      {codexDiagnostic.code} · {codexDiagnostic.message}
                    </em>
                  )}
                </span>
              </div>
            )}
            <button
              onClick={() => {
                setOpenMenu(null)
                onOpenSettings()
              }}
            >
              <IconSettings size={13} />
              <span>
                <strong>打开 Agent 设置</strong>
                <em>Codex、Claude Code、权限和凭证</em>
              </span>
            </button>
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
