import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import type { BackendConfig } from '../agent-core/backends/types'
import type { AgentRuntimeBinding } from '../../shared/agent-runtime'
import { probeCodexRuntime } from './codex-runtime-diagnostics'
import { AGY_PROFILE, probeAcpRuntime } from '../agent-core/backends/local-acp-backend'

export type LocalTaskRuntime = 'codex' | 'claude-code' | 'agy'

/**
 * Codex readiness probe budget. An idle probe takes ~1.5 s; 4 s timed out under load
 * (e.g. right after a previous Codex run) and reported Codex as unavailable.
 */
export const CODEX_PROBE_TIMEOUT_MS = 15_000

/**
 * Startup readiness only: never sends task content or retries a model/tool operation.
 * Runtimes are tried in `order` (Codex first by default, ADR 0023); the first ready one wins.
 */
export async function selectAutomaticTaskAgent(input: {
  workspacePath?: string
  claudeConfig: BackendConfig
  signal: AbortSignal
  order?: readonly LocalTaskRuntime[]
}): Promise<{ binding: Exclude<AgentRuntimeBinding, { kind: 'claude-local' }>; reason: string }> {
  const order = input.order?.length ? input.order : (['codex', 'claude-code'] as const)
  const misses: string[] = []
  let codexMessage = '未检查'
  let claudeReason = '未检查'
  let agyReason = ''
  for (const kind of order) {
    input.signal.throwIfAborted()
    if (kind === 'codex') {
      const budget = AbortSignal.timeout(CODEX_PROBE_TIMEOUT_MS)
      const diagnostic = await probeCodexRuntime(
        AbortSignal.any([input.signal, budget]),
        input.workspacePath,
      )
      input.signal.throwIfAborted()
      if (diagnostic.state === 'ready')
        return {
          binding: { kind: 'codex' },
          reason: misses.length ? misses.join(',') : 'CODEX_READY',
        }
      // A budget abort closes the probe and surfaces as a generic failure; name it instead.
      const timedOut = budget.aborted
      codexMessage = timedOut
        ? `启动检测超时（${CODEX_PROBE_TIMEOUT_MS / 1000} 秒内未完成握手），本机可能较忙，请稍后重试`
        : diagnostic.message
      misses.push('CODEX_UNAVAILABLE:' + (timedOut ? 'CODEX_PROBE_TIMEOUT' : diagnostic.code))
    } else if (kind === 'agy') {
      // Text-only Owner steps only (ADR 0030); lists models without a model turn.
      const agy = await probeAcpRuntime(
        AGY_PROFILE,
        AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]),
      )
      input.signal.throwIfAborted()
      if (agy.state === 'ready')
        return {
          binding: { kind: 'acp', implementationId: 'agy' },
          reason: misses.length ? misses.join(',') : 'AGY_READY',
        }
      agyReason = agy.message
      misses.push('AGY_UNAVAILABLE:' + agy.state)
    } else {
      claudeReason = await claudeReadiness(input.claudeConfig)
      input.signal.throwIfAborted()
      if (!claudeReason)
        return {
          binding: { kind: 'claude-code' },
          reason: misses.length ? misses.join(',') : 'CLAUDE_READY',
        }
      misses.push('CLAUDE_UNAVAILABLE')
    }
  }
  throw new Error(
    `没有可用的本地 Agent。Codex：${codexMessage}；Claude Code：${claudeReason}` +
      (agyReason ? `；Antigravity：${agyReason}` : ''),
  )
}

/** Empty string when Studio's Claude runtime can start; otherwise a credential-free reason. */
async function claudeReadiness(configured: BackendConfig): Promise<string> {
  const config = configured.type === 'local-claude-code' ? configured.claudeCode : null
  if (!config?.apiKey?.trim()) return '未配置 Studio Claude API Key'
  if (config.runtimeError || !config.claudeCodePath)
    return 'Claude 运行时未就绪，请检查 Studio 组件设置'
  try {
    await access(config.claudeCodePath, constants.X_OK)
    return ''
  } catch {
    return 'Claude 运行时未就绪，请检查 Studio 组件设置'
  }
}
