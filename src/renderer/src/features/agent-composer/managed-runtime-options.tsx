import { useState, useEffect } from 'react'
import type { AgentConversationState } from '../agent-conversations/conversation-state'
import { isOpenCode, type AgentRuntimeBinding } from '@shared/agent-runtime'
import { providerNames } from '@shared/model-connections'
import { useAgentStore } from '../../stores/agent-store'
import { HandoffMenu } from './HandoffMenu'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import type { AppSettings, ClaudeCodeStatus } from '@shared/ipc/settings'
import { CODEX_DIAGNOSTIC_LABELS, type CodexRuntimeDiagnostic } from '@shared/codex-runtime'
import { IconCheck, IconRefresh, IconRobot, IconSettings } from '../../components/common/Icons'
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

export interface RuntimeManagement {
  settings: AppSettings
  conversationId?: string
  runtimeBinding: AgentRuntimeBinding
  canChangeRuntime: boolean
  onRuntimeChange(binding: AgentRuntimeBinding): void
  onOpenSettings(): void
}
export function describeManagedRuntime(
  conversation: AgentConversationState,
  runtimeBinding: AgentRuntimeBinding,
  settings: AppSettings,
) {
  const relay = conversation.handoff?.remote
  const remote = conversation.remoteReview
  if (relay?.active) return { label: 'CodexHost', detail: relay.machine.name }
  if (remote?.automatic) return { label: 'CodexHost', detail: remote.name }
  if ('selection' in runtimeBinding && runtimeBinding.selection) {
    const { provider, model } = runtimeBinding.selection
    const label = isOpenCode(runtimeBinding) ? 'OpenCode' : 'Claude Code'
    return { label, compactLabel: label, detail: providerNames[provider] + ' · ' + model }
  }
  const runtimeLabel = isOpenCode(runtimeBinding)
    ? 'OpenCode'
    : runtimeBinding.kind === 'codex'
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
  const runtimeDetail = isOpenCode(runtimeBinding)
    ? 'Studio 密钥'
    : runtimeBinding.kind === 'codex'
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

  return {
    label: runtimeLabel,
    compactLabel: runtimeBinding.kind === 'codex' ? runtimeDetail : runtimeLabel,
    detail: runtimeDetail,
  }
}

// Only mounted when a runtime explicitly provides management and the menu opens.
export function ManagedRuntimeOptions({
  management,
  close,
  runtimeLabel,
}: {
  runtimeLabel: string
  management: RuntimeManagement
  close(): void
}) {
  const { conversationId, settings, runtimeBinding, canChangeRuntime, onRuntimeChange } = management
  // Cached quota only: opening the runtime menu never probes.
  const quotaBoard = useRuntimeQuotaStore((s) => s.board)
  const codexQuota = runtimeQuotaLine(quotaBoard, 'codex', Date.now())

  if (
    conversationId &&
    ordinaryAgentChat(conversationId) &&
    (runtimeBinding.kind !== 'acp' || isOpenCode(runtimeBinding))
  ) {
    return (
      <HandoffMenu key={conversationId} id={conversationId} settings={settings} close={close}>
        <RuntimeDetails management={management} close={close} runtimeLabel={runtimeLabel} compact />
      </HandoffMenu>
    )
  }
  return (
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
          close()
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
          close()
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
          close()
        }}
      >
        <IconRobot size={13} />
        <span>
          <strong>本机 Claude（我的登录）</strong>
          <em>使用本机 Claude Code 自己的登录（含订阅），不使用 Studio Key</em>
        </span>
        {runtimeBinding.kind === 'claude-local' && <IconCheck size={11} />}
      </button>
      <button
        onClick={() => {
          close()
          useAppPageStore.getState().openSettings('connections:opencode')
        }}
      >
        <IconRobot size={13} />
        <span>
          <strong>本机 OpenCode</strong>
          <em>打开设置 · 仅支持普通本地项目会话</em>
        </span>
      </button>
      <RuntimeDetails management={management} close={close} runtimeLabel={runtimeLabel} />
    </>
  )
}

function RuntimeDetails({
  management,
  close,
  runtimeLabel,
  compact = false,
}: {
  compact?: boolean
  management: RuntimeManagement
  close(): void
  runtimeLabel: string
}) {
  const { runtimeBinding, onOpenSettings, conversationId } = management
  const remote = useAgentStore((s) =>
    conversationId ? s.conversations[conversationId]?.handoff?.remote?.active : undefined,
  )
  const board = useRuntimeQuotaStore((s) => s.board)
  const quota = runtimeQuotaLine(board, 'codex', Date.now())
  const [claudeStatus, setClaudeStatus] = useState<ClaudeCodeStatus | null>(null)
  const [detectingClaude, setDetectingClaude] = useState(false)
  const [claudeError, setClaudeError] = useState<string | null>(null)
  const [codexDiagnostic, setCodexDiagnostic] = useState<CodexRuntimeDiagnostic | null>(null)
  const [codexDetecting, setCodexDetecting] = useState(false)
  const [codexDiagnosticError, setCodexDiagnosticError] = useState<string | null>(null)
  const claudeStatusLabel = getClaudeCodeStatusLabel(claudeStatus)
  const claudeStatusDetail = getClaudeCodeStatusDetail(claudeStatus)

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
    if (runtimeBinding.kind !== 'claude-code' || claudeStatus || detectingClaude || claudeError)
      return
    void detectClaudeCode()
  }, [runtimeBinding.kind, claudeStatus, detectingClaude, claudeError])

  const info = remote ? (
    <div className="agent-runtime-note">当前使用 CodexHost，额度由已授权的远端主机提供。</div>
  ) : (
    <>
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
                  : isOpenCode(runtimeBinding)
                    ? '本机 OpenCode · 使用 Studio 已关联的模型服务'
                    : 'Codex ACP 已停用；切换到 Codex 或 Claude Code 后从新会话继续，历史保留'
                : runtimeBinding.kind === 'claude-local'
                  ? '使用本机 Claude Code 自己的登录；Studio 不读取其凭证'
                  : '仅使用 Studio 配置的 API Key，与本机 Claude 登录隔离'}
          </em>
        </span>
      </div>
      {runtimeBinding.kind === 'claude-code' ? (
        <div className={`agent-runtime-status ${claudeStatus?.installed ? 'ready' : 'warning'}`}>
          <span className="agent-runtime-status-dot" />
          <span>
            <strong>{detectingClaude ? '检测中' : claudeStatusLabel}</strong>
            <em title={claudeError ?? claudeStatusDetail}>{claudeError ?? claudeStatusDetail}</em>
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
                    : isOpenCode(runtimeBinding)
                      ? 'Studio 管理 · 发送前确认 API 计费'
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
                  : isOpenCode(runtimeBinding)
                    ? 'Studio 管理'
                    : '已停用'
                : runtimeBinding.kind === 'claude-local'
                  ? '本机安装'
                  : getClaudeCodeSourceLabel(claudeStatus?.source ?? null)}
          </strong>
          <em>来源</em>
        </span>
        <span>
          <strong>
            {isOpenCode(runtimeBinding) && runtimeBinding.selection?.provider === 'opencode-go'
              ? 'Go 订阅'
              : isOpenCode(runtimeBinding) || runtimeBinding.kind === 'claude-code'
                ? 'API 按量计费'
                : '仅统计'}
          </strong>
          <em>费用策略</em>
        </span>
      </div>
    </>
  )
  const claudeQuota = runtimeQuotaLine(board, 'claude-local', Date.now())
  return (
    <>
      <button
        type="button"
        className="agent-runtime-quota-link"
        onClick={() => {
          close()
          useAppPageStore.getState().openSettings('compute-slots')
        }}
      >
        <span>
          <strong>全部运行时额度 ↗</strong>
          {compact && (
            <>
              <em className="agent-runtime-quota">
                本机 Codex 额度：{quota?.text ?? '暂无有效记录'}
              </em>
              {claudeQuota && <em>本机 Claude 额度：{claudeQuota.text}</em>}
            </>
          )}
          <em>仅显示上次检查结果</em>
        </span>
      </button>
      {compact ? (
        <details className="handoff-source">
          <summary>来源与费用</summary>
          {info}
        </details>
      ) : (
        info
      )}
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
          close()
          onOpenSettings()
        }}
      >
        <IconSettings size={13} />
        <span>
          <strong>打开 Agent 设置</strong>
          <em>Codex、Claude Code、权限和凭证</em>
        </span>
      </button>
    </>
  )
}
