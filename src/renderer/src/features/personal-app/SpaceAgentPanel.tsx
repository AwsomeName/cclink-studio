import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { useUIStore } from '../../stores/ui-store'
import { useFsStore } from '../../stores/fs-store'
import { ActivityPersonalizationIcon } from '../../components/activity-bar/activity-bar-icons'

type Panel = { workspacePath: string; instance: string; preview: () => void }
type Message = { user?: boolean; text: string; paths?: string[] }
type Session = { path: string; draft: string; messages: Message[]; pending?: string }
export const useSpacePanel = create<{
  revision: number
  panel?: Panel
  session?: Session
}>(() => ({ revision: 0 }))

export function showCustomizer(panel: Panel) {
  const { session } = useSpacePanel.getState()
  useSpacePanel.setState({
    panel,
    session:
      session?.path === panel.workspacePath
        ? session
        : { path: panel.workspacePath, draft: '', messages: [] },
  })
  useUIStore.getState().setAgentPanelMode('right', 'user')
}

export function hideCustomizer(instance: string) {
  if (useSpacePanel.getState().panel?.instance === instance)
    useSpacePanel.setState({ panel: undefined })
}
export function SpaceAgentPanel({ panel }: { panel: Panel }) {
  const session = useSpacePanel((s) => s.session)!
  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    input.current?.focus()
  }, [panel])
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [session.messages])
  const update = (patch: Partial<Session>) =>
    useSpacePanel.setState({ session: { ...session, ...patch } })
  const { workspacePath, instance } = panel
  const send = async () => {
    const request = session.draft.trim()
    if (!request || session.pending) return
    const messages = [...session.messages.slice(-59), { text: request, user: true }]
    update({ draft: '', pending: instance, messages })
    let result: Message
    try {
      const { edit, error } = await window.cclinkStudio.personalApp.control({
        workspacePath,
        instance,
        action: 'customize',
        request,
      })
      result = edit
        ? { text: edit.reply, paths: edit.paths }
        : { text: error ?? '未收到定制结果。' }
      if (edit?.paths.length) void useFsStore.getState().refreshWorkspace()
    } catch {
      result = { text: '定制会话已关闭，请从个性化设置重新打开。' }
    }
    const latest = useSpacePanel.getState().session
    if (latest?.pending === instance)
      useSpacePanel.setState({
        session: { ...latest, pending: undefined, messages: [...messages, result] },
      })
  }
  return (
    <section className="space-agent" aria-label="空间定制 Agent">
      <header>
        <ActivityPersonalizationIcon size={16} />
        <strong>空间定制 Agent</strong>
        <button aria-label="关闭定制对话" onClick={() => hideCustomizer(instance)}>
          ×
        </button>
      </header>
      <small>仅可修改「我的空间 / 应用/」内的页面源码</small>
      <div ref={log} role="log">
        <p>你想怎么改「我的空间」？修改后，等你预览并确认才会生效。</p>
        {!session.messages.length && (
          <button
            onClick={() => {
              update({ draft: '把日记标题居中，正文保持不变' })
              input.current?.focus()
            }}
          >
            把日记标题居中，正文保持不变
          </button>
        )}
        {session.messages.map((message, i) => (
          <div key={i} className={message.user ? 'user' : ''}>
            <p>{message.text}</p>
            {!!message.paths?.length && (
              <>
                {message.paths.map((p) => (
                  <code key={p}>✓ 应用/{p}</code>
                ))}
                <button onClick={panel.preview}>预览修改 →</button>
              </>
            )}
          </div>
        ))}
        {session.pending && <p>正在处理源码…</p>}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <textarea
          ref={input}
          aria-label="空间定制需求"
          placeholder="描述要修改的页面和效果…"
          maxLength={8000}
          value={session.draft}
          onChange={(e) => update({ draft: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <footer>
          专用会话
          {session.pending ? (
            <button
              type="button"
              onClick={() =>
                void window.cclinkStudio.personalApp.control({
                  workspacePath,
                  instance,
                  action: 'stopEdit',
                })
              }
            >
              停止
            </button>
          ) : (
            <button type="submit" disabled={!session.draft.trim()}>
              发送
            </button>
          )}
        </footer>
      </form>
    </section>
  )
}
