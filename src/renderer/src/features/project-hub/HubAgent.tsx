import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { useWorkspaceStore, useAgentStore } from '../../stores'
import { isHubWorkspace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { JournalEditContext, ReadingContext } from '../agent-conversations/reading-context'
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

function JournalEditPanel({
  rulesPath,
  todayPath,
  viewing,
  canSwitchReading,
  onSwitchReading,
  children,
}: {
  rulesPath: string
  todayPath?: string
  viewing: 'doc' | 'rules'
  canSwitchReading: boolean
  onSwitchReading: () => void
  children: (header?: ReactNode) => ReactNode
}) {
  const { panorama: p } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const selected = useAgentStore((s) => selectedProjectConversation(s, ref))
  useLayoutEffect(() => {
    if (!selected && isHubWorkspace(ref)) ensureProjectConversation(ref)
  }, [selected, ref])
  const activeConversationId = selected?.id ?? useAgentStore.getState().activeConversationId
  const draft = selected?.input
  const prompt =
    viewing === 'rules'
      ? '按我的优先级调整项目顺序，并改成按项目分小节的清单模板。'
      : '帮我修改生成规则.md，把最重要的项目排在最前面，忽略纯格式化提交。'
  const header = (
    <div className="hub-context">
      <div className="hub-flex">
        <span style={{ flex: 1, fontSize: 12, color: 'var(--text-secondary)' }}>
          可按当前权限修改 <code>生成规则.md</code> 与今日文档
        </span>
        <button type="button" onClick={() => p.setPanel(viewing === 'rules' ? 'doc' : 'rules')}>
          {viewing === 'rules' ? '查看内容' : '查看规则'}
        </button>
        {canSwitchReading && (
          <button type="button" onClick={onSwitchReading}>
            研发只读问答
          </button>
        )}
      </div>
      {!draft && (
        <button
          type="button"
          className="hub-prompt"
          onClick={() => useAgentStore.getState().setInput(prompt, activeConversationId)}
        >
          {prompt}
        </button>
      )}
    </div>
  )
  return (
    <JournalEditContext.Provider value={{ kind: 'journal-edit', rulesPath, todayPath, viewing }}>
      {children(header)}
    </JournalEditContext.Provider>
  )
}

function ReadingPanel({
  r,
  onSwitchJournalEdit,
  children,
}: {
  r: Research
  onSwitchJournalEdit?: () => void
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
    <div className="hub-context" data-hub-reading={onSwitchJournalEdit ? 'switchable' : 'readonly'}>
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
        {onSwitchJournalEdit && (
          <button type="button" onClick={onSwitchJournalEdit}>
            编辑规则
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
  const { research, route, panorama } = useHub()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const ready = useFixedSpacesStore((s) => isHubWorkspace(ref, s.spaces))
  const [preferReading, setPreferReading] = useState(false)
  if (!active) return <>{children()}</>
  if (!ready)
    return (
      <div className="hub-agent-placeholder">
        {notice}
        <div className="hub-context">正在打开项目管理工作空间…</div>
      </div>
    )
  const rulesPath = panorama.view?.rulesPath
  const inJournal = route === 'journal' && Boolean(rulesPath)
  if (inJournal && rulesPath && (!preferReading || !research)) {
    const todayPath =
      panorama.view?.day?.date === panorama.view?.today ? panorama.view?.markdownPath : undefined
    return (
      <JournalEditPanel
        rulesPath={rulesPath}
        todayPath={todayPath}
        viewing={panorama.panel === 'rules' ? 'rules' : 'doc'}
        canSwitchReading={Boolean(research)}
        onSwitchReading={() => setPreferReading(true)}
      >
        {children}
      </JournalEditPanel>
    )
  }
  if (!research)
    return (
      <div className="hub-agent-placeholder">
        {notice}
        <div className="hub-context">连接汇总仓库后可使用研发会话。</div>
      </div>
    )
  return (
    <ReadingPanel
      r={research}
      onSwitchJournalEdit={inJournal ? () => setPreferReading(false) : undefined}
    >
      {children}
    </ReadingPanel>
  )
}
