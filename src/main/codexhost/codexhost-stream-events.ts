import { hasCodexHostStream, type CodexHostLinkState } from '../../shared/codexhost-session'
import { record, text, type CodexHostEventCursor } from './codexhost-client'

/** Accommodates a JSON-escaped max-length user message echoed on the NDJSON stream. */
const MAX_EVENT_LINE_LENGTH = 8 * 1024 * 1024

/** Discrete lifecycle/title notifications that should bypass the 100 ms streaming cooldown. */
const IMMEDIATE_STREAM_METHODS = new Set([
  'error',
  'turn/error',
  'thread/error',
  'turn/start',
  'turn/started',
  'turn/canceled',
  'turn/completed',
  'turn/failed',
  'turn/interrupted',
  'turn/cancelled',
  'turn/aborted',
  'turn/stopped',
  'thread/started',
  'thread/closed',
  'thread/title/set',
  'thread/title/updated',
  'thread/deleted',
  'thread/archived',
  'thread/archive',
  'thread/unarchived',
  'thread/unarchive',
  'thread/name/set',
  'thread/name/updated',
  'thread/status/changed',
  'thread/fork',
])

interface StreamSnapshot {
  readonly state: CodexHostLinkState
  readonly retries: number
  readonly cursor?: Readonly<CodexHostEventCursor>
  readonly replayThrough?: Readonly<CodexHostEventCursor>
  readonly deferBackground?: boolean
}

interface HelloDecision {
  epoch: string | undefined
  cursorToSet: CodexHostEventCursor | undefined
  refreshSessions: boolean
  refreshFiles: boolean
}

export type CodexHostStreamDecision =
  | { kind: 'ignore' }
  | { kind: 'lag-reset'; cursor: CodexHostEventCursor }
  | ({ kind: 'hello' } & HelloDecision)
  | ({ kind: 'reset' } & HelloDecision)
  | {
      kind: 'changed'
      cursorToSet: CodexHostEventCursor | undefined
      clearReplayThrough: boolean
      threadId: string | undefined
      turnId?: string
      method: string | undefined
      isApprovalEvent: boolean
      isFollowUpEvent: boolean
      immediate: boolean
      noteDirectory: boolean
    }

/** Check the whole buffered chunk before consuming even its first complete line. */
export function readCodexHostEventLine(buffer: string) {
  if (buffer.length > MAX_EVENT_LINE_LENGTH) throw new Error('event line too long')
  const index = buffer.indexOf('\n')
  if (index < 0) return undefined
  return { line: buffer.slice(0, index).trim(), rest: buffer.slice(index + 1) }
}

export function decideCodexHostStreamEvent(
  line: string,
  snapshot: StreamSnapshot,
): CodexHostStreamDecision {
  let event: Record<string, unknown>
  try {
    event = record(JSON.parse(line))
  } catch {
    return { kind: 'ignore' }
  }
  const rawCursor = record(event['cursor'])
  const epoch = text(rawCursor['epoch'])
  const sequence = rawCursor['sequence']
  const cursor = epoch && typeof sequence === 'number' ? { epoch, sequence } : undefined
  if (event['type'] === 'hello') {
    const opened = !hasCodexHostStream(snapshot.state)
    const epochChanged = Boolean(snapshot.cursor && snapshot.cursor.epoch !== epoch)
    if (
      !opened &&
      event['reset'] === true &&
      !epochChanged &&
      snapshot.cursor &&
      cursor &&
      cursor.sequence > snapshot.cursor.sequence
    ) {
      return { kind: 'lag-reset', cursor }
    }
    const reset = event['reset'] === true || epochChanged
    return {
      kind: reset ? 'reset' : 'hello',
      epoch,
      // A hello can announce the end of a replay. Keep the old cursor until it arrives.
      cursorToSet: reset || !snapshot.cursor ? cursor : undefined,
      refreshSessions: reset || opened,
      refreshFiles: reset || (opened && snapshot.retries > 0),
    }
  }
  if (event['type'] !== 'changed') return { kind: 'ignore' }

  // Only filter overlap with the old stream while switching routes, within its generation.
  const { replayThrough } = snapshot
  if (
    cursor &&
    replayThrough &&
    cursor.epoch === replayThrough.epoch &&
    cursor.sequence <= replayThrough.sequence
  ) {
    return { kind: 'ignore' }
  }
  const threadId = text(event['threadId'])
  const method = text(event['method'])
  const turnId = text(event['turnId']) ?? text(record(event['turn']).id)
  const isApprovalEvent =
    /approval|interaction|request|question/i.test(method ?? '') &&
    !/\/(?:[^/]*delta|progress|tokenUsage\/updated)$/i.test(method ?? '')
  const isFollowUpEvent =
    (method?.startsWith('turn/') && IMMEDIATE_STREAM_METHODS.has(method)) || isApprovalEvent
  return {
    kind: 'changed',
    cursorToSet: cursor,
    clearReplayThrough: Boolean(replayThrough && cursor),
    threadId,
    ...(turnId && { turnId }),
    method,
    isApprovalEvent,
    isFollowUpEvent,
    immediate: isFollowUpEvent || Boolean(method && IMMEDIATE_STREAM_METHODS.has(method)),
    noteDirectory: !snapshot.deferBackground,
  }
}
