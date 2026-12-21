import type { AgentCommandResult } from './cclink-agent-process'

// Electron may write diagnostics before the CLI's JSON on the shared output pipe.
function report(output: string) {
  try {
    return JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
  } catch {
    return null
  }
}

/** Keep IDs, environment, paths and other CLI fields out of the host status. */
export function localAuthorization({ code, output }: AgentCommandResult) {
  const data = code === 0 ? report(output) : null
  const count = data?.paired_clients?.count
  const credentials = data?.credentials?.status
  if (!Number.isSafeInteger(count) || count < 0 || typeof credentials !== 'string') return null
  if (credentials === 'missing' && count === 0) return 'empty'
  if (credentials === 'expired' || credentials === 'expiring') return 'renew'
  if (credentials !== 'valid') return null
  return count > 0 ? 'paired' : 'empty'
}

/**
 * The cloud id of this computer's Agent, as its own `ping --json` reports it (also on a rejected
 * ping). It is the same id the paired-host list shows, so it marks “这台电脑” there.
 */
export function agentIdentity({ output }: AgentCommandResult): string | null | undefined {
  const data = report(output)
  // No report at all (crash, timeout): unknown, so the caller keeps what it knew.
  if (!data || typeof data !== 'object') return undefined
  const id = data.agent_id
  return typeof id === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/u.test(id) ? id : null
}

/** ping exits with 1 for both a cloud rejection and a network failure. */
export function authorizationFailure({ code, output }: AgentCommandResult): string | null {
  const data = code === 1 ? report(output) : null
  if (data?.ok !== false) return null
  const recovery =
    '可在「管理 Agent」中重置本机配对（会清除这台电脑的全部配对和会话），再用新码配对。'
  switch (data.code) {
    case 'TOKEN_EXPIRED':
      return '本机 Agent 续期凭证已过期。' + recovery
    case 'AGENT_NOT_FOUND':
    case 'UNAUTHORIZED':
      return '本机 Agent 授权已失效。' + recovery
    default:
      return null
  }
}

export function pairingReceipt({ code, output }: AgentCommandResult): boolean {
  if (/✗|Setup failed:|Pairing failed:|could not save its local state/i.test(output)) return false
  // pair also runs start. If only that later step failed, the host must still
  // check the saved state and run its own start check (including retries).
  const start = output.search(/^[ \t]*Starting Agent\.\.\.[ \t]*$/m)
  if (code !== 0 && !(code === 1 && start >= 0)) return false
  const setup = start >= 0 ? output.slice(0, start) : output
  if (/^[ \t]*✓ Paired client: .+$/m.test(setup)) return true
  // 0.8.50 may exit --setup with 0 on stdin EOF after a rejected code. The parent
  // then prints "Pairing saved." even though --setup never committed the identity.
  return (
    /^[ \t]*Setup complete\.[ \t]*$/m.test(setup) && /^[ \t]*✓ Pairing saved\.[ \t]*$/m.test(setup)
  )
}
