import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore, useAgentStore, useUIStore } from '../../stores'
import { ReadingContext } from '../agent-conversations/reading-context'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { researchReading } from './research-reading'
import { useHub } from './hub-context'
import type { Research } from './research-model'

const sessions = new Map<string, string>()
function ReadingPanel({ r, children }: { r: Research; children: ReactNode }) {
  const { path, scope, setScope, file } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const active = useAgentStore((s) => s.activeConversationId)
  const list = useUIStore((s) => s.agentContentMode === 'list')
  const [id, bind] = useState('')
  const source = JSON.stringify([workspaceRefKey(ref), r.data.repository ?? r.data.directory])
  const reading = useMemo(() => researchReading(r, path, scope, file), [r, path, scope, file])
  function selectSession() {
    const agent = useAgentStore.getState()
    const existing = sessions.get(source)
    const session = existing && agent.conversations[existing]
    if (session && !session.archivedAt) {
      agent.switchConversation(session.id)
      bind(session.id)
    } else {
      const created = agent.createConversation({
        runtime: createConversationRuntimeForWorkspace(ref),
      })
      agent.renameConversation(
        created,
        '研发总览 · ' + (r.data.catalog?.title ?? r.data.repository ?? '本机'),
      )
      sessions.set(source, created)
      bind(created)
    }
  }
  useLayoutEffect(() => {
    const before = useAgentStore.getState().activeConversationId
    selectSession()
    return () => {
      const agent = useAgentStore.getState()
      const prev = agent.conversations[before]
      if (
        prev &&
        !prev.archivedAt &&
        agent.activeConversationId === sessions.get(source) &&
        workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) === workspaceRefKey(ref)
      )
        agent.switchConversation(before)
    }
  }, [source])
  const [preview, toggle] = useState(false)
  const draft = useAgentStore((s) => s.conversations[active]?.input)
  const prompt =
    reading.label === '全公司研发'
      ? '哪些项目还有阻塞或跨仓联调？请列出依据和下一步。'
      : '梳理' + reading.label + '的最新进展、未验收事项和下一步，标明依据。'
  return (
    <div className="hub-agent">
      {!list &&
        (id === active ? (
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
        ) : (
          <div className="hub-context">
            <button onClick={selectSession}>当前会话未引用资料 · 回到研发会话</button>
          </div>
        ))}
      <ReadingContext.Provider value={id === active ? { ...reading, conversationId: id } : null}>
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
