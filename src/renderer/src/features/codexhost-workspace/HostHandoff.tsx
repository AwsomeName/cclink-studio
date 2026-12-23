import { useEffect, useState } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  type CodexHostSessionSummary,
  type CodexHostTurnView,
} from '@shared/codexhost-session'
import type { CodexHostHandoffInput } from '@shared/ipc/codexhost-workspace'
import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'

export function HostHandoffDialog({
  input,
  machine,
  source,
  schedule,
  onClose,
  onConfirm,
}: {
  input: CodexHostHandoffInput
  machine: string
  source: string
  schedule: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const [checked, setChecked] = useState(false)
  const fallback = input.completedTurnId !== input.turnId
  const title =
    (schedule ? '预约本轮结束后切换至 ' : '切换算力位至 ') + CODEXHOST_HARNESS_LABEL[input.target]
  return (
    <div
      className="chs-dialog-backdrop"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <div className="chs-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <strong>{title}</strong>
        <p>
          {machine} · {source} → {CODEXHOST_HARNESS_LABEL[input.target]}
        </p>
        <p>
          CodexHost 会把部分已完成的对话交给目标
          AI，内容可能发送给其模型服务商。较早的内容可能被省略，附件和审批留在原段。
        </p>
        <p>保留文字草稿，等你手动发送。原段待发队列将暂停。</p>
        {fallback && (
          <label>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            从上一次已完成的轮次交接。跳过未完成的请求，已执行的操作可能改变了文件，请先核对。
          </label>
        )}
        <div className="chs-dialog-actions">
          <button type="button" autoFocus onClick={onClose}>
            取消
          </button>
          <button type="button" disabled={fallback && !checked} onClick={onConfirm}>
            {schedule ? '确认预约' : '确认切换'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ancestors(sessions: CodexHostSessionSummary[], id: string | null) {
  const byId = new Map(sessions.filter((s) => !s.archivedAt).map((s) => [s.id, s]))
  const seen = new Set<string>()
  const chain: CodexHostSessionSummary[] = []
  let cursor = id ? byId.get(id) : undefined
  while (cursor?.handoff) {
    if (seen.has(cursor.id)) return []
    seen.add(cursor.id)
    const prev = byId.get(cursor.handoff.sourceId)
    if (
      !prev ||
      prev.machineId !== cursor.machineId ||
      prev.workspacePath !== cursor.workspacePath ||
      prev.harness !== cursor.handoff.sourceHarness
    )
      break
    chain.unshift(cursor)
    cursor = prev
  }
  return chain
}

type Page = { turns: CodexHostTurnView[]; before?: number; error?: boolean; loading?: boolean }
export function useHandoffTimeline(
  sessions: CodexHostSessionSummary[] | undefined,
  id: string | null,
  online: boolean,
  open: (id: string) => void,
  project: (turns: CodexHostTurnView[], id: string) => AgentPanelTimelineItem[],
) {
  const chain = ancestors(sessions ?? [], id)
  const [pages, setPages] = useState<Record<string, Page>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const key = JSON.stringify(chain.map((s) => [s.id, s.handoff]))
  const [depth, setDepth] = useState(5)
  const visible = chain.slice(-depth)
  async function load(target: CodexHostSessionSummary, before?: number, aborted?: () => boolean) {
    const sourceId = target.handoff!.sourceId
    const sessionId = target.id
    setPages((p) => ({ ...p, [sessionId]: { ...(p[sessionId] ?? { turns: [] }), loading: true } }))
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.handoffHistory({
        sessionId,
        sourceId,
        before,
      })
      if (!result.success) throw Error()
      if (aborted?.()) return
      setPages((p) => ({
        ...p,
        [sessionId]: {
          before: result.value.before,
          turns: [...result.value.turns, ...(before ? (p[sessionId]?.turns ?? []) : [])],
        },
      }))
    } catch {
      if (!aborted?.())
        setPages((p) => ({
          ...p,
          [sessionId]: { ...(p[sessionId] ?? { turns: [] }), error: true, loading: false },
        }))
    }
  }
  useEffect(() => {
    let stopped = false
    setPages({})
    if (online)
      void (async () => {
        for (const target of [...visible].reverse()) {
          if (stopped) break
          await load(target, undefined, () => stopped)
        }
      })()
    return () => {
      stopped = true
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
    timeline.push({
      kind: 'status',
      id: prefix,
      label,
      detail: '带入 ' + edge.included + ' 轮 · 省略 ' + edge.omitted + ' 轮',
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
        detail: '工具详情和附件保留在原段',
        action: { label: '查看原段', run: () => open(edge.sourceId) },
      })
  }
  return timeline
}
