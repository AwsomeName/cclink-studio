import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { hasClipboardFiles } from '../local-browse/paste-files'
import { useToastStore } from '../../components/common/Toast'
import { useUIStore } from '../../stores/ui-store'
import { useFsStore } from '../../stores/fs-store'
import { ActivityPersonalizationIcon } from '../../components/activity-bar/activity-bar-icons'

type Panel = {
  frontendId?: string
  frontendName?: string
  custom?: boolean
  workspacePath: string
  instance: string
  preview: () => void
}
type Message = { user?: boolean; text: string; paths?: string[] }
type Session = { path: string; draft: string; messages: Message[]; pending?: string }
export const useSpacePanel = create<{
  revision: number
  panel?: Panel
  session?: Session
}>(() => ({ revision: 0 }))

export function showCustomizer(panel: Panel) {
  const { session } = useSpacePanel.getState()
  const path = panel.frontendId
    ? panel.workspacePath + '/应用/前端/' + panel.frontendId
    : panel.workspacePath
  useSpacePanel.setState({
    panel,
    session: session?.path === path ? session : { path, draft: '', messages: [] },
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
  const api = window.cclinkStudio.personalApp
  const example = panel.frontendId
    ? '把标题居中，添加一行项目说明'
    : panel.custom
      ? '新增学生页，首页显示学生和课题统计，先用示例数据'
      : '把日记标题居中，正文保持不变'
  const send = async () => {
    const request = session.draft.trim()
    if (!request || session.pending) return
    const messages = [...session.messages.slice(-59), { text: request, user: true }]
    update({ draft: '', pending: instance, messages })
    let result: Message
    try {
      const { edit, error } = await (panel.frontendId
        ? api.frontend({
            workspacePath,
            instance,
            frontendId: panel.frontendId,
            action: 'customize',
            request,
          })
        : (panel.custom ? api.workspace : api.control)({
            workspacePath,
            instance,
            action: 'customize',
            request,
          }))
      result = edit
        ? { text: edit.reply + (error ? ' · ' + error : ''), paths: edit.paths }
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
      <small>
        {panel.frontendId ? (
          '仅可修改「' + panel.frontendName + '」的独立前端源码'
        ) : (
          <>
            仅可修改「{panel.custom ? workspacePath.split('/').at(-1) : '我的空间'} /
            应用/」内的页面源码
          </>
        )}
      </small>
      <div ref={log} role="log">
        <p>
          {panel.frontendId
            ? '描述需要调整的布局或内容。修改后点击「预览修改」，前端不能读取项目资料或管理端账号。'
            : panel.custom
              ? '想怎么改这个空间？页面调整即时显示。需要访问资料时，由你决定是否允许。'
              : '你想怎么改「我的空间」？修改后，等你预览并确认才会生效。'}
        </p>
        {!session.messages.length && (
          <button
            onClick={() => {
              update({ draft: example })
              input.current?.focus()
            }}
          >
            {example}
          </button>
        )}
        {!panel.frontendId &&
          panel.custom &&
          ['把首页标题居中', '在首页显示资料/组会记录.md，仅申请只读权限'].map((text) => (
            <button
              className="custom-suggestion"
              key={text}
              onClick={() => {
                update({ draft: text })
                input.current?.focus()
              }}
            >
              {text}
            </button>
          ))}
        {session.messages.map((message, i) => (
          <div key={i} className={message.user ? 'user' : ''}>
            <p>{message.text}</p>
            {!!message.paths?.length && (
              <>
                {message.paths.map((p) => (
                  <code key={p}>
                    ✓ {panel.frontendId ? '' : '应用/'}
                    {p}
                  </code>
                ))}
                <button onClick={panel.preview}>
                  {panel.custom && !panel.frontendId ? '查看效果 →' : '预览修改 →'}
                </button>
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
          onPaste={(event) => {
            const data = event.clipboardData
            if (!data) return
            const field = event.currentTarget
            const retained = field.value.length - (field.selectionEnd - field.selectionStart)
            // The customize contract accepts text only. Never paste a file's fallback
            // path, or let maxlength silently truncate a request before submission.
            const files = hasClipboardFiles(data)
            if (
              !files &&
              retained + data.getData('text/plain').replace(/\r\n/g, '\n').length <= field.maxLength
            )
              return
            event.preventDefault()
            useToastStore
              .getState()
              .show(
                files
                  ? '空间定制只支持文字，未粘贴文件或图片。'
                  : '空间定制需求最多 8,000 个字符，本次未粘贴。',
                'warning',
              )
          }}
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
                panel.frontendId
                  ? void api.frontend({
                      workspacePath,
                      instance,
                      frontendId: panel.frontendId,
                      action: 'stopEdit',
                    })
                  : void (panel.custom ? api.workspace : api.control)({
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
