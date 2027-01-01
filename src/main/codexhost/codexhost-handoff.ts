import { projectSuggestionText } from '../agent-core/backends/prompt-suggestion'
import { userRequest } from './codexhost-session-projection'
import { z } from 'zod'
import { sessionKey } from './codexhost-session-key'
import { record, type CodexHostClient } from './codexhost-client'
import {
  clipCodexHostText,
  type CodexHostHandoff,
  type CodexHostHistoryPage,
  type CodexHostSessionSummary,
} from '../../shared/codexhost-session'

const positive = z.int().positive()
const metadata = z.object({
  sourceThreadId: z.string().trim().min(1).max(128),
  sourceHarnessId: z.enum(['codex', 'antigravity', 'claude-code']),
  targetHarnessId: z.enum(['codex', 'antigravity', 'claude-code']),
  totalTurns: positive,
  boundaryTurnNumber: positive,
  includedTurnNumbers: z.array(positive),
  omittedTurns: z.int().nonnegative(),
  createdAtMs: z.int().nonnegative(),
})

/** Never retain the preview, model route, raw source ID, or any injected text. */
export function handoffOf(
  value: unknown,
  target: CodexHostSessionSummary,
): CodexHostHandoff | undefined {
  return handoffDetail(value, target)?.edge
}

function handoffDetail(value: unknown, target: CodexHostSessionSummary) {
  const data = metadata.safeParse(value).data
  if (
    !data ||
    data.sourceThreadId === target.id ||
    data.targetHarnessId !== target.harness ||
    data.sourceHarnessId === data.targetHarnessId ||
    data.boundaryTurnNumber > data.totalTurns ||
    data.includedTurnNumbers.some((n) => n > data.boundaryTurnNumber) ||
    new Set(data.includedTurnNumbers).size !== data.includedTurnNumbers.length
  )
    return
  return {
    sourceThreadId: data.sourceThreadId,
    edge: {
      sourceId: sessionKey({ ...target, id: data.sourceThreadId }),
      sourceHarness: data.sourceHarnessId,
      boundary: data.boundaryTurnNumber,
      included: data.includedTurnNumbers.length,
      omitted: data.omittedTurns,
      createdAt: data.createdAtMs,
    },
  }
}

export async function inspectHandoff(
  client: CodexHostClient,
  target: CodexHostSessionSummary,
  signal?: AbortSignal,
) {
  return (await inspectHandoffDetail(client, target, signal))?.edge
}

/** Keep the raw id local to the read that verifies the predecessor. */
export async function inspectHandoffDetail(
  client: CodexHostClient,
  target: CodexHostSessionSummary,
  signal?: AbortSignal,
) {
  const info = record(
    await client.call('codexhost/thread/inspect', { threadId: target.id }, { signal }),
  )
  if ((info.harnessId ?? 'codex') !== target.harness) return
  return handoffDetail(info.handoff, target)
}

const history = z.object({
  turns: z
    .array(
      z.object({
        turnNumber: positive,
        messages: z.array(z.object({ role: z.enum(['user', 'agent']), text: z.string() })).max(256),
      }),
    )
    .max(5),
  nextBeforeTurn: positive.nullable(),
})

export function historyPage(
  value: unknown,
  edge: CodexHostHandoff,
  before?: number,
): CodexHostHistoryPage {
  const page = history.safeParse(value).data
  const ceiling = before ?? edge.boundary + 1
  if (
    !page ||
    ceiling > edge.boundary + 1 ||
    (page.nextBeforeTurn && page.nextBeforeTurn >= ceiling) ||
    page.turns.some((t) => t.turnNumber >= ceiling) ||
    new Set(page.turns.map((t) => t.turnNumber)).size !== page.turns.length
  )
    throw Error('历史范围与交接点不符，请打开原段核对')
  return {
    before: page.nextBeforeTurn ?? undefined,
    turns: page.turns
      .sort((a, b) => a.turnNumber - b.turnNumber)
      .map((t) => ({
        id: edge.sourceId + '#' + t.turnNumber,
        state: 'completed',
        items: t.messages.map((message, i) => ({
          kind: message.role === 'agent' ? 'assistant' : 'user',
          id: String(i),
          text: clipCodexHostText(
            message.role === 'agent'
              ? projectSuggestionText(message.text, true).text
              : userRequest(message.text),
          ),
        })),
      })),
  }
}
