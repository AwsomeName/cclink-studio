import { isDeepStrictEqual } from 'node:util'
import { parseCodexHostModelRef } from '../../shared/codexhost-session'
import { record, text, type CodexHostClient } from './codexhost-client'
import { chronologicalTurns, liveStatus } from './codexhost-session-projection'
import { readOlderTurns } from './codexhost-turn-history'

type Row = Record<string, unknown>

export const forkErrors = new Map([
  [-32601, '这台主机不支持新建分支，请升级 CodexHost'],
  [-32076, '远端 AI 不支持分支或未能从该轮创建分支'],
  [-32080, '该轮有追加输入、缺少检查点或身份尚未确认，请重新打开会话后核对'],
  [-32079, '远端原生会话不可用，无法新建分支'],
  [-32081, '远端未能保存分支，请检查主机存储并核对会话列表'],
  [-32602, '远端拒绝了分支参数，请核对轮次和主机版本'],
])

// Host remembers the native model but the official runtime defaults a fork's
// permission profile to its own config. Never take this value from the renderer.
export function forkParams(
  threadId: string,
  lastTurnId: string,
  native: boolean,
  configuration: Row,
) {
  const base = { threadId, lastTurnId, excludeTurns: true }
  if (!native) return base
  const mode = text(configuration.effectivePermissionModeId)
  if (!mode) throw Error('主机未报告原生 Codex 权限档，无法核验分支权限')
  return {
    ...base,
    deferGoalContinuation: true,
    ...(mode === ':codexhost-approve-for-me'
      ? {
          permissions: ':workspace',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'auto_review',
        }
      : { permissions: mode }),
  }
}

export function verifyForkConfiguration(before: Row, after: Row) {
  if (
    before.effectivePermissionModeId !== after.effectivePermissionModeId ||
    !isDeepStrictEqual(
      parseCodexHostModelRef(before.effectiveModel),
      parseCodexHostModelRef(after.effectiveModel),
    )
  )
    throw Error('分支的模型或权限档与来源不一致')
}

export async function branchHistory(
  client: CodexHostClient,
  id: string,
  snapshot: Row,
  signal?: AbortSignal,
) {
  const page = record(snapshot.turnsPage)
  const cursor = text(page.nextCursor)
  if (!Array.isArray(page.data) || (page.nextCursor != null && !cursor))
    throw Error('远端历史页不完整')
  const older = cursor ? await readOlderTurns(client, id, cursor, signal, true) : []
  const turns = chronologicalTurns(
    { turnsPage: { data: [...page.data, ...older] } },
    page.data.length,
  )
  const seen = new Set<string>()
  for (const turn of turns) {
    const key = text(turn.id)
    if (!key || key.length > 512 || seen.has(key) || !Array.isArray(turn.items) || turn.unchanged)
      throw Error('远端轮次缺失或重复')
    if (liveStatus(turn.status)) throw Error('请等待当前轮次、审批和提问处理完毕')
    seen.add(key)
  }
  return turns
}

// A plugin can regenerate all item and turn IDs. Compare the ordered conversation,
// ignoring tool payloads (truncated by snapshot) and transport-only annotations.
function messages(turn: Row, summary: boolean) {
  const items = (turn.items as unknown[]).map(record)
  const rows = items.filter((i) => ['userMessage', 'agentMessage', 'plan'].includes(String(i.type)))
  const compared = summary
    ? [
        rows.find((i) => i.type === 'userMessage'),
        rows
          .slice()
          .reverse()
          .find((i) => i.type === 'agentMessage'),
      ]
    : rows
  return compared.flatMap((i) =>
    !i
      ? []
      : [
          i.type === 'userMessage'
            ? {
                role: 'user',
                content: Array.isArray(i.content)
                  ? i.content
                      .map(record)
                      .map((p) => (p.type === 'text' ? { type: p.type, text: p.text } : p))
                  : [],
              }
            : { role: i.type, text: i.text },
        ],
  )
}

export function throughReply(turns: Row[], turnId: string) {
  const index = turns.findIndex((t) => t.id === turnId)
  const turn = turns[index]
  if (
    !turn ||
    turn.status !== 'completed' ||
    record(turn.codexhostTurnOutcome).status === 'unknown' ||
    turn.itemsView === 'summary' ||
    !messages(turn, false).some((m) => m.role !== 'user' && text(m.text))
  )
    throw Error('原回复不存在、尚未完成或仅有精简历史')
  return turns.slice(0, index + 1)
}

export function verifyForkHistory(expected: Row[], actual: Row[]) {
  if (
    actual.length !== expected.length ||
    actual.some((turn, i) => {
      const source = expected[i]!
      const summary = source.itemsView === 'summary' || turn.itemsView === 'summary'
      const a = messages(source, summary),
        b = messages(turn, summary)
      return (
        source.status !== turn.status ||
        record(source.codexhostTurnOutcome).status !== record(turn.codexhostTurnOutcome).status ||
        !a.length ||
        !isDeepStrictEqual(a, b) ||
        (i === expected.length - 1 && !b.some((m) => m.role !== 'user' && text(m.text)))
      )
    })
  )
    throw Error('分支历史截断核验失败')
  return text(actual.at(-1)!.id)!
}
