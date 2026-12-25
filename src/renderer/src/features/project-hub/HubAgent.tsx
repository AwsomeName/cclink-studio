import { useLayoutEffect, useMemo, type ReactNode } from 'react'
import { useWorkspaceStore, useAgentStore } from '../../stores'
import { isHubWorkspace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { ReadingContext } from '../agent-conversations/reading-context'
import {
  ensureProjectConversation,
  selectedProjectConversation,
} from '../agent-conversations/project-conversations'
import { researchReading } from './research-reading'
import { basename } from './hub-files'
import { useHub } from './hub-context'
import type { Research } from './research-model'

// The reading panel can be unmounted when the first citation is made.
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

function ReadingPanel({
  r,
  children,
}: {
  r: Research
  children: (header?: ReactNode) => ReactNode
}) {
  const { path, scope, setScope, references, setReferences, preview, setPreview: toggle } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const source = r.data.repository ?? r.data.directory
  const selected = useAgentStore((s) =>
    source ? selectedProjectConversation(s, ref, source) : undefined,
  )
  const id = selected?.id
  useLayoutEffect(() => {
    if (!id) ensureHubConversation(r.data)
  }, [id, ref, r.data])
  const pins = id ? references[id] : undefined
  const reading = useMemo(() => researchReading(r, path, scope, '', pins), [r, path, scope, pins])
  if (!id) return null
  const draft = selected && selected.input
  const prompt =
    reading.label === '全公司研发'
      ? '哪些项目还有阻塞或跨仓联调？请列出依据和下一步。'
      : '梳理' + reading.label + '的最新进展、未验收事项和下一步，标明依据。'
  const header = (
    <div className="hub-context">
      <div className="hub-flex">
        <select value={scope} aria-label="AI 资料范围" onChange={(e) => setScope(e.target.value)}>
          <option value="auto">跟随页面 · {scope === 'auto' ? reading.label : '当前资料'}</option>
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
  )
  return (
    <ReadingContext.Provider value={{ ...reading, scope, source, conversationId: id }}>
      {children(header)}
    </ReadingContext.Provider>
  )
}
export function HubAgent({
  active,
  notice,
  children,
}: {
  active: boolean
  /** Shown above the placeholder too, where there is no conversation header. */
  notice?: ReactNode
  children: (header?: ReactNode) => ReactNode
}) {
  const { research } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const ready = useFixedSpacesStore((s) => isHubWorkspace(ref, s.spaces))
  if (!active) return <>{children()}</>
  if (!ready || !research)
    return (
      <div className="hub-agent-placeholder">
        {notice}
        <div className="hub-context">
          {!ready ? '正在打开项目管理工作空间…' : '连接汇总仓库后可使用研发会话。'}
        </div>
      </div>
    )
  return <ReadingPanel r={research}>{children}</ReadingPanel>
}
