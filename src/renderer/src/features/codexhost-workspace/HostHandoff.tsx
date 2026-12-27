import { useLayoutEffect, useRef, useState } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  type CodexHostSessionSummary,
  type CodexHostTurnView,
} from '@shared/codexhost-session'
import { handoffLineage } from '../agent-conversations/session-groups'
import { codexHostRelation } from './codexhost-session-nodes'
import { useCodexHostSessionStore } from './codexhost-session-store'
import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'

type Page = { turns: CodexHostTurnView[]; before?: number; error?: boolean; loading?: boolean }
export function useHandoffTimeline(
  sessions: CodexHostSessionSummary[] | undefined,
  id: string | null,
  online: boolean,
  open: (id: string) => void,
  project: (turns: CodexHostTurnView[], id: string) => AgentPanelTimelineItem[],
) {
  // Every segment after the first carries the handoff that started it.
  const chain = handoffLineage(
    (sessions ?? []).map((session) => ({
      id: session.id,
      relation: codexHostRelation(session),
      session,
    })),
    id,
  )
    .slice(1)
    .map((node) => node.session)
  const outboxes = useCodexHostSessionStore((state) => state.outboxes)
  const [pages, setPages] = useState<Record<string, Page>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const key = JSON.stringify(chain.map((s) => [s.id, s.handoff]))
  const [depth, setDepth] = useState(5)
  const visible = chain.slice(-depth)
  const requests = useRef(new Map<string, object>())
  async function load(target: CodexHostSessionSummary, before?: number) {
    const sourceId = target.handoff!.sourceId
    const sessionId = target.id
    if (requests.current.has(sessionId)) return
    const ticket = {}
    requests.current.set(sessionId, ticket)
    const current = () => requests.current.get(sessionId) === ticket
    setPages((p) => ({ ...p, [sessionId]: { ...(p[sessionId] ?? { turns: [] }), loading: true } }))
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.handoffHistory({
        sessionId,
        sourceId,
        before,
      })
      if (!result.success) throw Error()
      if (!current()) return
      setPages((p) => ({
        ...p,
        [sessionId]: {
          before: result.value.before,
          turns: [...result.value.turns, ...(before ? (p[sessionId]?.turns ?? []) : [])],
        },
      }))
    } catch {
      if (current())
        setPages((p) => ({
          ...p,
          [sessionId]: { ...(p[sessionId] ?? { turns: [] }), error: true, loading: false },
        }))
    } finally {
      if (current()) requests.current.delete(sessionId)
    }
  }
  useLayoutEffect(() => {
    let stopped = false
    setPages({})
    if (online)
      void (async () => {
        for (const target of [...visible].reverse()) {
          if (stopped) break
          await load(target)
        }
      })()
    return () => {
      stopped = true
      requests.current.clear()
    }
  }, [key, online, depth])
  const timeline: AgentPanelTimelineItem[] = []
  if (chain.length > depth)
    timeline.push({
      kind: 'status',
      id: 'prior',
      label: '还有更早的交接段',
      action: { label: '向前查看', run: () => setDepth((n) => n + 5) },
    })
  for (const target of visible) {
    const edge = target.handoff!
    const page = pages[target.id]
    const label =
      CODEXHOST_HARNESS_LABEL[edge.sourceHarness] + ' → ' + CODEXHOST_HARNESS_LABEL[target.harness]
    const prefix = 'handoff:' + target.id
    if (page?.before || page?.error)
      timeline.push({
        kind: 'status',
        id: prefix + '-more',
        label: page.error ? '前段历史暂不可用' : '更早的对话',
        action:
          online && !page.loading
            ? { label: page.error ? '重试' : '加载更多', run: () => void load(target, page.before) }
            : undefined,
      })
    if (page?.turns.length) timeline.push(...project(page.turns, edge.sourceId))
    const shown = expanded[target.id]
    const queue = outboxes[edge.sourceId]
    const queued = queue?.pauseReason ? queue.items.length : 0
    const archived = sessions?.find((session) => session.id === edge.sourceId)?.archivedAt
    timeline.push({
      kind: 'status',
      id: prefix,
      label,
      detail:
        '带入 ' +
        edge.included +
        ' 轮 · 省略 ' +
        edge.omitted +
        ' 轮' +
        (queued ? ' · 原段暂停队列 ' + queued + ' 条' : ''),
      action: {
        label: shown ? '收起详情' : '展开详情',
        run: () => setExpanded((p) => ({ ...p, [target.id]: !shown })),
      },
    })
    if (shown)
      timeline.push({
        kind: 'status',
        id: prefix + '-detail',
        label: '交接至原段第 ' + edge.boundary + ' 轮',
        detail:
          (archived ? '原段已归档，恢复后可查看工具详情和附件' : '工具详情和附件保留在原段') +
          (queued ? '，' + queued + ' 条排队消息也在原段等待处理' : ''),
        action: archived
          ? undefined
          : { label: '查看原段工具输出', run: () => open(edge.sourceId) },
      })
  }
  return timeline
}
