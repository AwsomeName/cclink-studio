import { useEffect, useRef, useState } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import type { AgentMessage } from '../../types'
import type { Affair } from './affair'
import { session } from './owner-agent'
import { parseOwnerConversation } from '@shared/owner/profile'

const SHOW_PROCESS = 'cclink-owner-show-process'
export function showAffairProcess(affairId: string, mode: string): void {
  window.dispatchEvent(new CustomEvent(SHOW_PROCESS, { detail: { affairId, mode } }))
}

export function processRecordText(message: Pick<AgentMessage, 'content' | 'rawText'>): string {
  return (
    message.content
      .map((block) => {
        if (block.type === 'text') return block.text
        if (block.type === 'thinking') return block.thinking
        return JSON.stringify(block, null, 2)
      })
      .join('\n') || message.rawText
  )
}

/** Display only. Reading a protocol or worker transcript never selects its runtime session. */
export function AffairProcessRecord({ a }: { a: Affair }) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState('main')
  const [error, setError] = useState('')
  const section = useRef<HTMLDetailsElement>(null)
  const conversations = useAgentStore((s) => s.conversations)
  const modes = Object.keys(conversations)
    .flatMap((id) => {
      const parsed = parseOwnerConversation(id)
      return parsed?.affairId === a.id ? [parsed.mode] : []
    })
    .sort()
  const selected = conversations[session(a, mode)]
  useEffect(() => {
    const show = (e: Event) => {
      const target = (e as CustomEvent<{ affairId: string; mode: string }>).detail
      if (target.affairId !== a.id) return
      setMode(target.mode)
      setOpen(true)
      section.current?.scrollIntoView({ block: 'start' })
    }
    window.addEventListener(SHOW_PROCESS, show)
    return () => window.removeEventListener(SHOW_PROCESS, show)
  }, [a.id])
  useEffect(() => {
    if (!open) return
    let current = true
    setError('')
    void useAgentStore
      .getState()
      .loadAffairHistory(a.id)
      .catch((e) => {
        if (current) setError('读取过程记录失败：' + String(e))
      })
    return () => {
      current = false
    }
  }, [open, a.id])
  const messages = selected?.messages.filter((m) => m.id !== 'welcome') ?? []
  return (
    <details
      ref={section}
      className="own-affair-process"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>过程记录（只读）</summary>
      {open && (
        <>
          <label>
            选择记录{' '}
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              {[...new Set(['main', ...modes, mode])].map((m) => (
                <option value={m} key={m}>
                  {m === 'main'
                    ? '原始协调协议'
                    : m === 'chat'
                      ? '历史协调对话'
                      : '执行会话 ' + m.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          {error && <p role="alert">{error}</p>}
          {!messages.length && <p>暂无这段会话的过程记录。</p>}
          {messages.map((m) => (
            <div key={m.id}>
              <small>{m.role}</small>
              <pre>{processRecordText(m)}</pre>
            </div>
          ))}
        </>
      )}
    </details>
  )
}
