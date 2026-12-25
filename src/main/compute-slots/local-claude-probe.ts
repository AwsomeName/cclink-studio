import { detectLocalClaudeForOwnLogin } from '../agent/claude-code-detector'
import { withClaudeControlQuery } from '../agent-core/runtime/claude-control-query'
import { buildOwnLoginClaudeEnvironment } from '../agent-core/runtime/claude-process-environment'
import { ClaudeSdkUnavailableError } from '../agent-core/runtime/claude-transport'
import type { ClaudeTransport } from '../agent-core/runtime/claude-transport-types'

// Leave headroom inside the shared 20 s node timeout for Codex and agy.
const USAGE_TIMEOUT_MS = 12_000

export type ClaudeUsageResult =
  | { usage: unknown }
  | { errorCode: 'CLI_NOT_FOUND' | 'TIMEOUT' | 'INCOMPATIBLE' | 'UNKNOWN'; detail: string }

export async function probeLocalClaudeUsage(
  signal: AbortSignal,
  transport?: ClaudeTransport,
): Promise<ClaudeUsageResult> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(USAGE_TIMEOUT_MS)])
  try {
    limit.throwIfAborted()
    const { path } = await detectLocalClaudeForOwnLogin()
    if (!path) return { errorCode: 'CLI_NOT_FOUND', detail: '未找到本机 Claude Code' }
    // Query the CLI's own subscription even when Studio inherited an API proxy.
    // Keep USER and LOGNAME: macOS Claude Code needs them to find its own login.
    const env = buildOwnLoginClaudeEnvironment()
    for (const key of Object.keys(env)) {
      if (/^ANTHROPIC_|^CLAUDE_CODE_(USE_|PROVIDER_MANAGED_BY_HOST|OAUTH_TOKEN)/.test(key))
        delete env[key]
    }
    return await withClaudeControlQuery<ClaudeUsageResult>(
      {
        lane: 'own-login',
        executablePath: path,
        env,
        settings: { disableAllHooks: true },
        tools: [],
        permissionMode: 'dontAsk',
      },
      limit,
      async (probe) => {
        const response = await probe.getUsage()
        if (!response.supported) {
          return { errorCode: 'INCOMPATIBLE', detail: response.reason }
        }
        return { usage: response.usage }
      },
      transport,
    )
  } catch (error) {
    if (error instanceof ClaudeSdkUnavailableError) {
      return { errorCode: 'INCOMPATIBLE', detail: error.message }
    }
    if (limit.aborted) return { errorCode: 'TIMEOUT', detail: '本机 Claude 额度查询超时' }
    return { errorCode: 'UNKNOWN', detail: '本机 Claude 额度查询失败，请检查 CLI 版本、登录与网络' }
  }
}
