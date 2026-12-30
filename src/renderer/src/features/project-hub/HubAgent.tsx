import { plainMessage } from '@shared/message-parts'
import { useMemo, type ReactNode } from 'react'
import { useWorkspaceStore, useAgentStore } from '../../stores'
import { isHubWorkspace } from '../workspace-open/fixed-spaces-store'
import { MessageReferenceContext } from '../agent-conversations/message-reference'
import {
  belongsToProject,
  ensureProjectConversation,
  selectedProjectConversation,
} from '../agent-conversations/project-conversations'
import { researchReading } from './research-reading'
import { basename } from './hub-files'
import { useHub } from './hub-context'
import type { Research } from './research-model'

// The side panel can be unmounted when the first citation is made.
export function ensureHubConversation(data: Research['data']) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const source = data.repository ?? data.directory
  if (!source || !isHubWorkspace(ref)) return null
  return ensureProjectConversation(
    ref,
    source,
    '研发总览 · ' + (data.catalog?.title ?? data.repository ?? '本机'),
  )
}

export function HubAgent({
  active,
  pinnedId,
  children,
}: {
  active: boolean
  pinnedId?: string
  children: (header?: ReactNode) => ReactNode
}) {
  const {
    research,
    source,
    route,
    panorama,
    path,
    scope,
    setScope,
    references,
    setReferences,
    preview,
    setPreview,
  } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const selected = useAgentStore((s) => {
    if (!active) return
    if (!pinnedId) return selectedProjectConversation(s, ref, source)
    const chat = s.conversations[pinnedId]
    return chat && !chat.archivedAt && belongsToProject(chat, ref, source) ? chat : undefined
  })
  const id = selected?.id
  const pins = id ? references[id] : undefined
  const reading = useMemo(
    () =>
      research
        ? researchReading(research, path, scope, '', pins)
        : { materials: '', label: '暂无资料' },
    [research, path, scope, pins],
  )
  if (!active || !id) return <>{children()}</>
  const view = route === 'journal' ? panorama.view : null
  const journal = view?.rulesPath
    ? {
        rulesPath: view.rulesPath,
        todayPath: view.todayPath,
      }
    : undefined
  const rules = panorama.panel === 'rules'
  const prompt = journal
    ? rules
      ? '按我的优先级调整项目顺序，并改成按项目分小节的清单模板。'
      : '帮我修改生成规则.md，把最重要的项目排在最前面，忽略纯格式化提交。'
    : reading.label === '全公司研发'
      ? '哪些项目还有阻塞或跨仓联调？请列出依据和下一步。'
      : '梳理' + reading.label + '的最新进展、未验收事项和下一步，标明依据。'
  const header = (research || journal) && (
    <div className="hub-context">
      <div className="hub-flex">
        {research && (
          <>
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
                {research.groups.map((g) => (
                  <option key={g.id} value={'product:' + g.id}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="研发项目">
                {research.projects.map((p) => (
                  <option key={p.id} value={'project:' + p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            </select>
            <button onClick={() => setPreview(!preview)} aria-expanded={preview}>
              {preview ? '收起' : '引用预览'}
            </button>
          </>
        )}
        {journal && (
          <button type="button" onClick={() => panorama.setPanel(rules ? 'doc' : 'rules')}>
            {rules ? '查看内容' : '查看规则'}
          </button>
        )}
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
          <p>发送时附上以下引用资料。切换范围保留会话历史。</p>
          <pre>
            {reading.materials
              ? JSON.stringify(JSON.parse(reading.materials), null, 2)
              : reading.label}
          </pre>
        </>
      )}
      {!selected.input && (journal || reading.materials) && (
        <button
          className="hub-prompt"
          onClick={() => useAgentStore.getState().setInput(plainMessage(prompt), id)}
        >
          {prompt}
        </button>
      )}
    </div>
  )
  return (
    <MessageReferenceContext.Provider value={{ ...reading, source, conversationId: id, journal }}>
      {children(header)}
    </MessageReferenceContext.Provider>
  )
}
