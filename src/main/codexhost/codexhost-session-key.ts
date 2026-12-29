import { createHash } from 'node:crypto'
import type { CodexHostSessionSummary } from '../../shared/codexhost-session'

type Target = Pick<CodexHostSessionSummary, 'machineId' | 'workspacePath' | 'id'>
const sessionKeys = new Map<string, string>()

// Opaque, bounded Studio id for projections, queues and local state. Only the
// Host adapter ever sends the original thread id over the wire.
export function sessionKey({ machineId, workspacePath, id }: Target): string {
  const input = JSON.stringify([machineId, workspacePath, id])
  const cached = sessionKeys.get(input)
  if (cached) {
    sessionKeys.delete(input)
    sessionKeys.set(input, cached)
    return cached
  }
  const key = 'ch1:' + createHash('sha256').update(input).digest('base64url')
  if (input.length <= 4096) {
    if (sessionKeys.size >= 512) sessionKeys.delete(sessionKeys.keys().next().value!)
    sessionKeys.set(input, key)
  }
  return key
}
export function scopedSessionId(id: string) {
  return /^ch1:[\w-]{43}$/.test(id)
}
export function projectSession(session: CodexHostSessionSummary): CodexHostSessionSummary {
  return { ...session, id: sessionKey(session) }
}
export function matchesSession(target: Target, id: string) {
  return scopedSessionId(id) ? sessionKey(target) === id : target.id === id
}
