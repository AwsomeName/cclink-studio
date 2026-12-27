import { BotSingleCommandBar } from './BotSingleCommandBar'
import React, { useRef, useEffect } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { studioToolPermissions } from '../../components/agent-panel/studio-tool-permissions'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'
import { useSupervisor, useBotDraft } from './use-bot-supervisor'

export function BotManagedInspector() {
  const { snapshot, task, doc, session, step, current, command, tell, busy, stage } =
    useSupervisor()
  const chat = useAgentStore((s) => (session ? s.conversations[session.id] : undefined))
  const pending = useAgentStore((s) => s.pendingConfirmations)
  const permissions = studioToolPermissions(
    pending.filter((p) => session && p.conversationId === session.id),
  )
  const [input, set] = useBotDraft('message-' + session?.id, '')
  const stream = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = stream.current
    if (node) node.scrollTop = node.scrollHeight
  }, [chat?.messages])
  const taking = doc?.status === 'paused_by_user' && session?.paused
  const active = session && !session.treeMissing && current === step && !task?.readOnly
  const traces = snapshot?.diagnostics.recentDecisions.filter((d) => d.taskId === doc?.id)
  return (
    <aside className="bot-inspector">
      <header>
        <strong>
          {step?.kind === 'affair' ? '项目交办' : '托管会话'} {step?.id}
        </strong>
        <small>{taking ? '本人直控' : '只读投影'}</small>
      </header>
      <div className="bot-stream" ref={stream} role="log">
        {chat?.messages
          .filter((m) => m.id !== 'welcome')
          .map(
            (m) =>
              (m.rawText ||
                m.content.some((b) => b.type === 'tool_use' || b.type === 'tool_result')) && (
                <article key={m.id}>
                  <small>
                    {m.role === 'user' ? '指令' : 'Agent'}
                    {m.isStreaming ? ' · 输出中' : ''}
                  </small>
                  <div>{m.rawText}</div>
                  {m.content.map((b) =>
                    b.type === 'tool_use' ? (
                      <small key={b.id}>调用 · {b.name}</small>
                    ) : b.type === 'tool_result' ? (
                      <small key={b.tool_use_id}>
                        {b.is_error ? '工具返回错误' : '工具已返回'}
                      </small>
                    ) : null,
                  )}
                </article>
              ),
          )}
        {!chat && (
          <p>
            {step?.kind === 'affair'
              ? '进度同步自「交办」 · ' + step.target
              : '派发后可在此查看托管会话的实时输出。'}
          </p>
        )}
      </div>
      {permissions.map((p) => (
        <article key={p.id}>
          <strong>{p.title}</strong>
          {p.rows.map((row) => (
            <p key={row.label}>
              {row.label} · {row.value}
            </p>
          ))}
          {p.actions.map((a) => (
            <button key={a.id} onClick={a.onInvoke}>
              {a.label}
            </button>
          ))}
        </article>
      ))}
      {active && taking && chat && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (!input.trim() || chat.activeRunId) return
            try {
              const r = await createConversationRunController({ conversationId: session.id }).send(
                input,
              )
              if (r.status === 'accepted') set('')
              else tell(r.status === 'failed' ? r.error : '会话暂不可用，请稍后重试')
            } catch (e) {
              tell(String(e))
            }
          }}
        >
          <textarea
            aria-label="本人消息"
            placeholder="直接发给当前托管会话"
            value={input}
            onChange={(e) => set(e.target.value)}
          />
          <button disabled={!input.trim() || !!chat.activeRunId}>发送本人消息</button>
        </form>
      )}
      {active && taking ? (
        <button disabled={busy || !!chat?.activeRunId} onClick={() => void command('resume')}>
          交回 Bot 督导
        </button>
      ) : (
        active &&
        ((doc?.status === 'running' && stage === 'monitoring') || doc?.status === 'blocked') && (
          <button onClick={() => void command('pause')} disabled={busy}>
            跳入接管
          </button>
        )
      )}
      <section className="bot-audit">
        <h4>事件与拐点决策</h4>
        {doc?.log
          .slice()
          .reverse()
          .map((entry, i) => (
            <p key={i}>{entry}</p>
          ))}
        {traces?.map((t, i) => (
          <p key={i}>
            {t.trigger} → {t.action ?? t.reason ?? t.worktree ?? '决策未完成'} · {t.durationMs} ms{' '}
            {t.exitCode !== undefined && 'exit=' + t.exitCode}
          </p>
        ))}
      </section>
      {taking ? (
        <details>
          <summary>单次督导指令</summary>
          <BotSingleCommandBar />
        </details>
      ) : (
        <BotSingleCommandBar />
      )}
    </aside>
  )
}
