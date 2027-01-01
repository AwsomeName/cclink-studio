import { handoffLabels, localHandoffKindSchema } from '@shared/agent-handoff'
import { botSlotsSchema } from '@shared/bot-supervisor/bot-supervisor-types'
import React from 'react'
import { useUIStore } from '../../stores/ui-store'
import { useAgentStore } from '../../stores/agent-store'
import {
  useProjectSessions,
  selectProjectConversation,
  revealAgentChatAndFocus,
} from '../agent-conversations/project-conversations'
import { badge, goal, ledger, useSupervisor } from './use-bot-supervisor'

import { openAgentFileTab } from '../../stores/tab-store'
import { fileTabDraft } from '../local-browse/local-file-draft'
import { openProjectDocument } from '../task-tabs/task-actions'

function showProjectFile(panel: 'files' | 'handoffs') {
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  ui.showPanel(panel)
}
function openSession(id: string, workspace: Parameters<typeof selectProjectConversation>[0]) {
  if (selectProjectConversation(workspace, undefined, id)) {
    useUIStore.getState().showProjectNav()
    revealAgentChatAndFocus({ conversationId: id })
  }
}
export function BotSupervisorSidebar() {
  const { workspace, snapshot, api, project, task, session, run, busy, select } = useSupervisor()
  const { groups } = useProjectSessions(workspace ?? { kind: 'global' })
  const slots = snapshot?.slots ?? { worker: 'codex', decision: 'codex' }
  const chats = useAgentStore((s) => s.conversations)
  if (!workspace || workspace.kind !== 'local')
    return <div className="bot-ui bot-list">项目 Bot · 仅限本地项目</div>
  function openRule(relative: string) {
    const root = project.rootPath
    showProjectFile('files')
    openAgentFileTab(
      fileTabDraft(
        {
          name: relative.split('/').at(-1)!,
          path: root + '/Bot/' + relative,
          type: 'file',
          extension: '.md',
        },
        root,
      ),
      root,
    )
  }
  return (
    <section className="bot-ui bot-list">
      <header>
        <strong>项目 Bot</strong>
        {snapshot && (
          <button
            role="switch"
            aria-label="项目 Bot 开关"
            aria-checked={snapshot.enabled}
            disabled={busy}
            onClick={() =>
              void run(() => api.setEnabled({ ...project, enabled: !snapshot.enabled }))
            }
          >
            {snapshot.enabled ? '已开启' : '未开启'}
          </button>
        )}
      </header>
      {snapshot?.enabled ? (
        <>
          {(['worker', 'decision'] as const).map((key) => (
            <label key={key}>
              {key === 'worker' ? '工作算力位' : '决策算力位'}
              <select
                value={slots[key]}
                disabled={busy}
                onChange={(e) => {
                  const next = botSlotsSchema.parse({ ...slots, [key]: e.target.value })
                  void run(
                    () => api.setSlots({ ...project, slots: next }),
                    '算力位已保存，新会话生效，已有会话保持原算力位',
                  )
                }}
              >
                {(key === 'worker'
                  ? localHandoffKindSchema
                  : botSlotsSchema.shape.decision
                ).options.map((kind) => (
                  <option key={kind} value={kind}>
                    {handoffLabels[kind]}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <div className="bot-actions">
            <button onClick={() => openRule('SOUL.md')}>SOUL.md</button>
            <button onClick={() => openRule('记忆/工作规则.md')}>记忆 / 工作规则</button>
          </div>
          <header>
            督导事务 · {snapshot.tasks.length}
            <button onClick={() => select({ newTask: true })}>＋ 新建事务</button>
          </header>
          {snapshot.tasks.map((t) => (
            <button
              className="bot-row"
              key={t.file}
              aria-pressed={task?.file === t.file}
              onClick={() => select({ file: t.file })}
            >
              <span title={goal(t)}>{goal(t)}</span>
              <small>{badge(t)}</small>
            </button>
          ))}
          {ledger(task)
            ?.steps.filter(
              (s) =>
                s.kind === 'affair' &&
                /^交办\/[^/\\]+\/事务\.md$/.test(s.target) &&
                !s.target.includes('..'),
            )
            .map((s) => (
              <button
                className="bot-row"
                key={s.id}
                onClick={() => {
                  showProjectFile('handoffs')
                  openProjectDocument(project.rootPath + '/' + s.target, s.description)
                }}
              >
                <span>↗ 交办 · {s.description}</span>
              </button>
            ))}
          <h4>托管会话 · Bot</h4>
          {snapshot.sessions.map((s) => {
            const item = snapshot.tasks.find((t) => ledger(t)?.id === s.taskId)
            if (
              !item ||
              !ledger(item)?.steps.some((step) => step.id === s.stepId && step.target === s.id)
            )
              return null
            return (
              <button
                key={s.id}
                className="bot-row"
                aria-pressed={s.id === session?.id}
                onClick={() => select({ file: item.file, step: s.stepId })}
              >
                <span>
                  {s.stepId} · {chats[s.id]?.title || goal(item)}
                </span>
                {s.paused && <small>暂停</small>}
              </button>
            )
          })}
          {!snapshot.sessions.length && <p>派发后显示托管会话</p>}
        </>
      ) : (
        <p>按需开启，独立于项目交办。</p>
      )}
      <h4>手动会话 · Bot 不可接管</h4>
      {groups.current.map((c) => (
        <button className="bot-row" key={c.id} onClick={() => openSession(c.id, workspace)}>
          <span>{c.title}</span>
        </button>
      ))}
      {!groups.current.length && <p>暂无手动会话</p>}
    </section>
  )
}
