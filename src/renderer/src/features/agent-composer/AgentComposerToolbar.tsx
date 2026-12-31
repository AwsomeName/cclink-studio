import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { AGENT_IMAGE_ACCEPT } from '../agent-conversations/image-attachments'
import { ManagedRuntimeOptions, type RuntimeManagement } from './managed-runtime-options'
import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import type { PermissionMode } from '../../types'
import type { AgentContextCompactionState } from '../../stores/agent-store'
import {
  supportsCompactionFocus,
  supportsManualCompaction,
  type AgentRuntimeBinding,
} from '@shared/agent-runtime'
import { compactionResultText, formatTokens } from '../agent-conversations/context-compaction'
import {
  IconChevronDown,
  IconFile,
  IconPaperclip,
  IconRefresh,
  IconSparkle,
} from '../../components/common/Icons'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { AgentPermissionModeMenu } from './agent-permission-mode-menu'
import { AgentModelPicker, type AgentComposerModelControl } from './agent-model-picker'
import type { MachineAccessControl } from './use-machine-access'
import type { useActiveTabCapture } from './use-active-tab-capture'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'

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
  contextUsage: AgentContextUsageSnapshot | null
  contextCompaction: AgentContextCompactionState
  canCompact: boolean
  /** The Agent is replying; compaction has to wait for it. */
  running?: boolean
  runtimeBinding?: AgentRuntimeBinding
  onCompactContext?: (instructions: string) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AgentContextUsageControl({
  contextUsage,
  contextCompaction,
  canCompact,
  running,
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
  // Some remote hosts report only a percentage.
  const windowText =
    contextUsage && contextUsage.maxTokens > 0
      ? `${formatTokens(contextUsage.totalTokens)}/${formatTokens(contextUsage.maxTokens)}`
      : null
  const windowTitle = windowText ? ` · ${windowText.replace('/', ' / ')} tokens` : ''
  const contextCategories = [...(contextUsage?.categories ?? [])]
    .filter((category) => category.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 5)

  const compactTitle =
    compactTone === 'compacting'
      ? '正在压缩上下文'
      : contextUsage
        ? compactTone === 'critical'
          ? `上下文即将耗尽 ${contextPercent}%${windowTitle}${canCompact ? '，点击可立即压缩' : ''}`
          : `上下文 ${contextPercent}%${windowTitle}`
        : '上下文占用将在 Agent 运行后显示'

  return (
    <div className="agent-chat-usage" ref={contextRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`agent-chat-usage-button ${compactTone}`}
        data-agent-action="contextUsage"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={compactTitle}
        aria-label={contextUsage ? `上下文占用 ${contextPercent}%` : '上下文占用未知'}
        onClick={() => setOpen(!open)}
      >
        {compactTone === 'compacting' ? (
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
            {onCompactContext ? <span className="agent-ctx-hint">建议压缩</span> : null}
            <IconChevronDown size={10} className="agent-ctx-caret" />
          </>
        ) : (
          <>
            <span className="agent-ctx-bar" aria-hidden="true">
              <span className="agent-ctx-bar-fill" style={{ width: `${clampedPercent}%` }} />
            </span>
            <span className="agent-ctx-pct">{contextPercent}%</span>
            {windowText ? (
              <>
                <span className="agent-ctx-sep" aria-hidden="true">
                  ·
                </span>
                <span className="agent-ctx-tokens">{windowText}</span>
              </>
            ) : null}
            <IconChevronDown size={10} className="agent-ctx-caret" />
          </>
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
            <em>{contextUsage ? contextUsage.model : '等待运行时上报'}</em>
          </span>
          <b>{contextUsage ? `${contextPercent}%` : '未知'}</b>
        </div>

        {contextUsage ? (
          <>
            <div className="agent-context-usage-meter" aria-hidden="true">
              <span style={{ width: `${contextPercent}%` }} />
            </div>
            {windowText ? (
              <div className="agent-context-usage-total">
                <span>{formatTokens(contextUsage.totalTokens)} 已使用</span>
                <span>共 {formatTokens(contextUsage.maxTokens)}</span>
              </div>
            ) : null}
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
            {contextUsage.isAutoCompactEnabled === null ? null : (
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
            )}
          </>
        ) : (
          <div className="agent-context-empty">发送一条消息后，运行时会上报占用</div>
        )}

        {contextCompaction.status !== 'idle' && (
          <div className={`agent-context-compact-result ${contextCompaction.status}`} role="status">
            <span>{compactionStatusLabel(contextCompaction)}</span>
            {contextCompaction.status !== 'compacting' && contextCompaction.updatedAt ? (
              <strong>{formatClock(contextCompaction.updatedAt)}</strong>
            ) : null}
          </div>
        )}

        {onCompactContext ? (
          <div className="agent-context-compact-controls">
            {supportsCompactionFocus(runtimeBinding) ? (
              <input
                value={compactInstructions}
                onChange={(event) => setCompactInstructions(event.target.value)}
                placeholder="可选：指定要保留的重点"
                maxLength={1000}
                disabled={contextCompaction.status === 'compacting'}
              />
            ) : null}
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
                  {contextCompaction.status === 'compacting'
                    ? '可能需要一两分钟，完成后在对话中显示结果'
                    : canCompact
                      ? '保留当前会话并生成摘要'
                      : !supportsManualCompaction(runtimeBinding)
                        ? '当前 Agent 暂不支持手动压缩'
                        : running
                          ? '当前回复结束后可用'
                          : '会话启动后可用'}
                </em>
              </span>
            </button>
          </div>
        ) : null}
      </FloatingSurface>
    </div>
  )
}

export interface RuntimeOptions {
  label: string
  detail?: string
  compactLabel?: string
  management?: RuntimeManagement
  /** Replaces the menu body for a runtime that Studio does not manage (e.g. CodexHost). */
  renderMenu?(close: () => void): ReactNode
  fixedReason?: string
}

export interface AgentComposerToolbarProps {
  permissionMode?: PermissionMode
  activePermissionMode?: PermissionMode
  permissionDisabledReason?: string
  machineAccess?: MachineAccessControl
  runtime: RuntimeOptions
  model?: AgentComposerModelControl
  loading: boolean
  contextUsage?: AgentContextUsageSnapshot | null
  contextUsageSupported?: boolean
  contextCompaction?: AgentContextCompactionState
  canCompact?: boolean
  onPermissionModeChange?: (mode: PermissionMode) => void
  onCompactContext?: (instructions: string) => void
  onOpenResourceMenu?: () => void
  onOpenSkillMenu?: () => void
  onAddFiles?: (files: File[]) => void
  onAddImages?: (files: File[]) => void
  activeTabCapture?: ReturnType<typeof useActiveTabCapture>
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
type ComposerMenuName = 'add' | 'permission' | 'context' | 'runtime' | 'model'

export function useComposerMenu(request: AgentComposerToolbarProps['menuRequest']) {
  const [openMenu, setOpenMenu] = useState<ComposerMenuName | null>(null)
  useEffect(() => {
    if (request) setOpenMenu(request.menu)
  }, [request])
  return { openMenu, setOpenMenu }
}

export function AgentComposerToolbarView({
  runtime,
  model,
  permissionDisabledReason,
  imageDisabledReason,
  permissionMode,
  activePermissionMode,
  machineAccess,
  loading,
  onPermissionModeChange,
  onOpenResourceMenu,
  onOpenSkillMenu,
  onAddImages,
  activeTabCapture,
  onAddFiles,

  menu: { openMenu, setOpenMenu },
  sendButton,
}: AgentComposerToolbarProps & { menu: ReturnType<typeof useComposerMenu> }): ReactElement {
  const addRef = useRef<HTMLDivElement>(null)
  const runtimeRef = useRef<HTMLDivElement>(null)
  const runtimeMenuId = useId()
  const imageInputRef = useRef<HTMLInputElement>(null)
  const captureDisabledReason =
    imageDisabledReason ||
    (!onAddImages
      ? '当前会话不支持添加图片'
      : !activeTabCapture
        ? '左侧没有激活的标签页'
        : activeTabCapture.disabledReason)
  const captureKey = useCommandShortcutLabel('agent.captureActiveTab')
  const captureTitle =
    captureDisabledReason ||
    (captureKey ? `${activeTabCapture?.title}（${captureKey}）` : activeTabCapture?.title)
  const runtimeOpen = openMenu === 'runtime'
  const toggleMenu = (menu: ComposerMenuName): void => {
    setOpenMenu((current) => (current === menu ? null : menu))
  }
  useEffect(() => {
    if (!model && openMenu === 'model') setOpenMenu(null)
  }, [model, openMenu, setOpenMenu])

  const permissionMenu = (
    <AgentPermissionModeMenu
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
            <IconPaperclip size={14} />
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
        <button
          type="button"
          className="agent-composer-icon-btn"
          data-agent-action="captureActiveTab"
          style={captureDisabledReason ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
          disabled={Boolean(captureDisabledReason)}
          title={captureTitle}
          aria-label={captureTitle}
          onClick={() => {
            if (onAddImages && !captureDisabledReason) activeTabCapture?.capture()
          }}
        >
          <svg
            width="14"
            height="14"
            style={{ flexShrink: 0 }}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M2.5 5V3.5a1 1 0 0 1 1-1H5M11 2.5h1.5a1 1 0 0 1 1 1V5M13.5 11v1.5a1 1 0 0 1-1 1H11M5 13.5H3.5a1 1 0 0 1-1-1V11" />
            <rect x="5.2" y="5.5" width="5.6" height="5" rx="1" />
          </svg>
        </button>
      </div>
      <div className="agent-composer-tools">
        <div className="agent-composer-menu-wrap" ref={runtimeRef}>
          <button
            className="agent-model-btn"
            data-agent-action="runtime"
            aria-controls={runtimeMenuId}
            aria-expanded={runtimeOpen}
            title="运行环境"
            onClick={() => toggleMenu('runtime')}
          >
            <span className="agent-runtime-label">{runtime.compactLabel ?? runtime.label}</span>
            <IconChevronDown size={12} />
          </button>
          <FloatingSurface
            id={runtimeMenuId}
            anchorRef={runtimeRef}
            open={runtimeOpen}
            placement="top-start"
            className="agent-composer-menu agent-runtime-menu"
            onRequestClose={() => setOpenMenu(null)}
          >
            {runtimeOpen &&
              (runtime.management ? (
                <ManagedRuntimeOptions
                  runtimeLabel={runtime.label}
                  management={runtime.management}
                  close={() => setOpenMenu(null)}
                />
              ) : runtime.renderMenu ? (
                runtime.renderMenu(() => setOpenMenu(null))
              ) : (
                <div className="agent-runtime-note">
                  {runtime.fixedReason ?? '当前会话的运行环境已固定'}
                </div>
              ))}
          </FloatingSurface>
        </div>
        {permissionMenu}
        {model ? (
          <AgentModelPicker
            control={model}
            open={openMenu === 'model'}
            onOpenChange={(open) => setOpenMenu(open ? 'model' : null)}
          />
        ) : null}
        <span className="agent-composer-send-slot">{sendButton}</span>
      </div>
    </div>
  )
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
  return compactionResultText(state)
}

function formatClock(time: number): string {
  return new Date(time).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
