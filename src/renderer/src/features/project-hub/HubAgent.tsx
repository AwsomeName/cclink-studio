import { useLayoutEffect, useMemo, type ReactNode } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore, useAgentStore, useUIStore } from '../../stores'
import { ReadingContext } from '../agent-conversations/reading-context'
import { conversationWorkspaceKey } from '../agent-conversations/conversation-workspace-state'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { researchReading } from './research-reading'
import { basename } from './hub-files'
import { useHub } from './hub-context'
import type { Research } from './research-model'

// The reading panel can be unmounted when the first citation is made.
export function ensureHubConversation(data: Research['data']) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const source = data.repository ?? data.directory
  if (!source || ref.kind === 'remote') return null
  const key = workspaceRefKey(ref)
  const agent = useAgentStore.getState()
  const candidates = Object.values(agent.conversations).filter(
    (c) => c.hubSource === source && conversationWorkspaceKey(c) === key && !c.archivedAt,
  )
  const selected = candidates.find((c) => c.id === agent.selectedHubConversationId)
  if (selected) return selected.id
  const existing = candidates.sort((a, b) => b.updatedAt - a.updatedAt)[0]
  if (existing) {
    agent.switchConversation(existing.id)
    return existing.id
  }
  const created = agent.createConversation({
    hubSource: source,
    runtime: createConversationRuntimeForWorkspace(ref),
  })
  agent.renameConversation(
    created,
    '研发总览 · ' + (data.catalog?.title ?? data.repository ?? '本机'),
  )
  return created
}

function ReadingPanel({ r, children }: { r: Research; children: ReactNode }) {
  const { path, scope, setScope, references, setReferences, preview, setPreview: toggle } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const list = useUIStore((s) => s.agentContentMode === 'list')
  const source = r.data.repository ?? r.data.directory
  const key = workspaceRefKey(ref)
  const selected = useAgentStore(
    (s) => s.selectedHubConversationId && s.conversations[s.selectedHubConversationId],
  )
  const id =
    selected &&
    !selected.archivedAt &&
    selected.hubSource === source &&
    conversationWorkspaceKey(selected) === key
      ? selected.id
      : null
  useLayoutEffect(() => {
    if (!id) ensureHubConversation(r.data)
  }, [id, key, r.data])
  const pins = id ? references[id] : undefined
  const reading = useMemo(() => researchReading(r, path, scope, '', pins), [r, path, scope, pins])
  if (!id) return null
  const draft = selected && selected.input
  const prompt =
    reading.label === '全公司研发'
      ? '哪些项目还有阻塞或跨仓联调？请列出依据和下一步。'
      : '梳理' + reading.label + '的最新进展、未验收事项和下一步，标明依据。'
  return (
    <div className="hub-agent">
      {!list && (
        <div className="hub-context">
          <div className="hub-flex">
            <select
              value={scope}
              aria-label="AI 资料范围"
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="auto">
                跟随页面 · {scope === 'auto' ? reading.label : '当前资料'}
              </option>
              <option value="all">全公司研发</option>
              <optgroup label="产品">
                {r.groups.map((g) => (
                  <option key={g.id} value={'product:' + g.id}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="研发项目">
                {r.projects.map((p) => (
                  <option key={p.id} value={'project:' + p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            </select>
            <button onClick={() => toggle(!preview)} aria-expanded={preview}>
              {preview ? '收起' : '引用预览'}
            </button>
          </div>
          {!!pins?.length && (
            <div className="hub-flex hub-pins">
              {pins.map((p) => (
                <button
                  key={p}
                  title={'移除引用 · ' + p}
                  aria-label={'移除引用 ' + p}
                  onClick={() =>
                    setReferences((prev) => ({ ...prev, [id]: pins.filter((x) => x !== p) }))
                  }
                >
                  <span>{basename(p)}</span> ×
                </button>
              ))}
            </div>
          )}
          {preview && (
            <>
              <p>发送时附上以下资料，仅限文字问答。切换范围保留会话历史。</p>
              <pre>
                {reading.materials
                  ? JSON.stringify(JSON.parse(reading.materials), null, 2)
                  : reading.label}
              </pre>
            </>
          )}
          {!draft && (
            <button
              className="hub-prompt"
              onClick={() => useAgentStore.getState().setInput(prompt, id)}
            >
              {prompt}
            </button>
          )}
        </div>
      )}
      <ReadingContext.Provider value={{ ...reading, source, conversationId: id }}>
        {children}
      </ReadingContext.Provider>
    </div>
  )
}
export function HubAgent({ active, children }: { active: boolean; children: ReactNode }) {
  const { research } = useHub()
  const remote = useWorkspaceStore((s) => s.activeWorkspaceRef.kind === 'remote')
  if (!active) return <>{children}</>
  if (remote || !research)
    return (
      <div className="hub-context">
        {remote
          ? '请切换至本地工作区后打开项目管理，研发资料不会发送到远端设备。'
          : '连接汇总仓库后可使用研发会话。'}
      </div>
    )
  return <ReadingPanel r={research}>{children}</ReadingPanel>
}
