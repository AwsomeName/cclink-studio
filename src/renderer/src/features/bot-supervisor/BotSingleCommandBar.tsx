import React from 'react'
import { useSupervisor, useBotDraft } from './use-bot-supervisor'
export function BotSingleCommandBar() {
  const { doc, stage, task, project, api, run, busy, select, command } = useSupervisor()
  const [text, set] = useBotDraft('text', ''),
    [commands, setCommands] = useBotDraft('commands', '')
  const idle =
    !doc ||
    (!stage &&
      !task?.readOnly &&
      ['paused_by_user', 'blocked', 'running', 'waiting_review'].includes(doc.status))
  if ((task && !doc) || doc?.status === 'done' || doc?.status === 'dropped') return null
  const label = doc ? '单次督导指令' : '督导目标'
  return (
    <form
      className="bot-bar"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!text.trim() || !idle || busy) return
        const ok = doc
          ? await command('instruction', text)
          : await run(
              () =>
                api.create({
                  ...project,
                  goal: text.trim(),
                  verifyCommands: commands
                    .split('\n')
                    .map((c) => c.trim())
                    .filter(Boolean),
                }),
              '',
              (id) => select({ file: id + '.bot.md' }),
            )
        if (ok) {
          set('')
          setCommands('')
        }
      }}
    >
      {!doc && (
        <details>
          <summary>验收命令 · 可选</summary>
          <textarea
            aria-label="验收命令"
            placeholder="每行一条，运行前由你确认"
            value={commands}
            onChange={(e) => setCommands(e.target.value)}
          />
        </details>
      )}
      <textarea
        aria-label={label}
        placeholder={idle ? label + '…' : stage ? '暂停督导后可下达指令' : '请先确认并开始督导'}
        disabled={!idle || busy}
        value={text}
        onChange={(e) => set(e.target.value)}
        maxLength={doc ? 12000 : 32000}
      />
      <header>
        <small>单次处理，不累积聊天上下文</small>
        <button className="primary" disabled={!idle || busy || !text.trim()}>
          {doc ? '发送指令' : '创建事务'}
        </button>
      </header>
    </form>
  )
}
