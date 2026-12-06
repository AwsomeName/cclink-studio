import type { AgentMessage } from '../../types'
import { next, type Affair } from './affair'
import { pendingCount } from './affair-plan'
import { groupOf, statusChips } from './owner-status'

// The affair conversation shown in the Agent panel (docs/design/bot-affair-chat-2026-12-06).
// The affair record stays the only owner of the chat; these are read-only projections into the
// shapes Studio's conversation components draw. Nothing here is written to the Agent store.

/** One row of the affair conversation, in record order. */
export type AffairChatEntry =
  | {
      kind: 'message'
      message: AgentMessage
      /** The delivery message: the report button hangs under it. */
      report?: boolean
      /** The Bot's answer to this question id: its directive state hangs under it. */
      answers?: string
    }
  | { kind: 'pending'; id: string; queued: boolean }
  | { kind: 'failed'; id: string; questionId: string; question: string; error: string }

function message(id: string, role: 'user' | 'assistant', text: string): AgentMessage {
  return { id, role, content: [{ type: 'text', text }], rawText: text, timestamp: 0 }
}

export function affairChatEntries(
  a: Affair,
  question: { id: string | null; queued: boolean },
): AffairChatEntry[] {
  const r = a.research!
  const saveFailed = !!a.directory?.error
  const out: AffairChatEntry[] = []
  r.chat.forEach((m, i) => {
    const id = 'affair-' + a.id + '-' + i
    const delivered = m.who === 'Owner' && !!r.report && m.text === r.report.conclusion
    const text = delivered
      ? saveFailed
        ? '引文已核对。原报告待保存，重试时会直接写入这份报告。'
        : '调研简报写好了，已核对 ' +
          r.report!.items.length +
          ' 条引文，可展开之前的判断回看补查原因。'
      : m.text
    out.push({
      kind: 'message',
      message: message(id, m.who === 'Owner' ? 'assistant' : 'user', text),
      report: delivered && !saveFailed && !!a.directory?.reportFile,
    })
    if (!m.questionId) return
    if (m.answer)
      out.push({
        kind: 'message',
        message: message(id + '-answer', 'assistant', m.answer),
        answers: m.questionId,
      })
    else if (m.questionId === question.id)
      out.push({ kind: 'pending', id: id + '-pending', queued: question.queued })
    else
      out.push({
        kind: 'failed',
        id: id + '-failed',
        questionId: m.questionId,
        question: m.text,
        error: m.answerError || '上次提问尚未取得答复。',
      })
  })
  return out
}

/** What waits on the user in this affair, as counted on the strip and the board. */
export function affairWaiting(
  a: Affair,
  state: { active: boolean; questionId: string | null; permissions: number },
) {
  const r = a.research!
  const saveFailed = !!a.directory?.error
  const { active, questionId } = state
  const ready = !active && !a.confirmed && r.phase === 'ready' && !!r.plan
  const canConfirm = ready && !saveFailed && !questionId
  const waitingForReentry = next(a, active || !!questionId)[0] === '待恢复'
  const resumable = (r.phase === 'error' || waitingForReentry) && !saveFailed && !active
  const needsRecovery = saveFailed || resumable
  const deciding = !saveFailed && !active && r.phase === 'decide' && !!r.block && !r.proposal
  const confirmingRevision = !saveFailed && !active && !!r.proposal
  return {
    ready,
    canConfirm,
    waitingForReentry,
    resumable,
    needsRecovery,
    deciding,
    confirmingRevision,
    count: pendingCount(
      a,
      canConfirm,
      state.permissions,
      needsRecovery || deciding || confirmingRevision ? 1 : 0,
    ),
  }
}

export type AffairPill = { tone: 'amber' | 'blue' | 'green' | 'gray'; label: string }

/** The strip's one status: what waits on you first, then whether the Bot is working. */
export function affairPill(a: Affair, working: boolean, waiting: number): AffairPill {
  if (waiting > 0) return { tone: 'amber', label: '等你 ' + waiting }
  if (working) return { tone: 'blue', label: '进行中' }
  const [state] = next(a, false)
  if (groupOf(a, false) === 'done') return { tone: 'green', label: state }
  return { tone: 'gray', label: state === '进行中' ? '已停下' : state }
}

/**
 * The run bar under the conversation, only while the affair runs or a question waits: what the
 * Bot is doing, the latest log line and the web calls used.
 */
export function affairRunBar(
  a: Affair,
  state: { active: boolean; workerLoading: boolean; webLimit: number },
): { owner: string; worker: string; latest?: string; web?: string } | null {
  if (!state.active) return null
  const r = a.research!
  const chips = statusChips(a, true, state.workerLoading)
  return {
    owner: chips.owner,
    worker: chips.worker,
    latest: r.log.at(-1),
    web: r.web ? '联网 ' + r.web.used + ' / ' + state.webLimit : undefined,
  }
}
