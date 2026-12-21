import { createHash } from 'node:crypto'
import type { CodexHostSessionSummary } from '../../shared/codexhost-session'

type Target = Pick<CodexHostSessionSummary, 'machineId' | 'workspacePath' | 'id'>
// Opaque, bounded Studio id for projections, queues and local state. Only the
// Host adapter ever sends the original thread id over the wire.
export function sessionKey({ machineId, workspacePath, id }: Target): string {
  return (
    'ch1:' +
    createHash('sha256')
      .update(JSON.stringify([machineId, workspacePath, id]))
      .digest('base64url')
  )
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
