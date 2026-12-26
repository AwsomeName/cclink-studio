import { forgetBotEdits, confirmBotPageClose } from './bot-setting-drafts'
import { useEffect, useState } from 'react'
import {
  OWNER_LEVEL_LABELS,
  ownerDeskConversation,
  type OwnerDeletion,
  type DeletedOwner,
  type OwnerProfile,
} from '@shared/owner/profile'
import { processRecordText } from './affair-process-record'
import { useAgentStore } from '../../stores/agent-store'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import type { AgentConversationState } from '../agent-conversations/conversation-state'
import { normalizeConversationSnapshot } from '../agent-conversations/conversation-workspace-state'
import type { AgentMessage } from '../../types'
import { useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { homeLabel } from './affair-home'
import { useAppPageStore } from '../../stores/app-page-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches } from './affair-home'
import { openOwnerDesk, openOwnerSettings } from './owner-workbench'

export function DeleteOwner({ p }: { p: OwnerProfile }) {
  const [check, setCheck] = useState<OwnerDeletion>()
  const [target, setTarget] = useState('')
  const recipient = useOwnerProfiles((s) => s.items.find((b) => b.id === target))
  const full = useAgentStore((s) => s.permissionMode === 'full')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const api = window.cclinkStudio.ownerProfiles
  async function run(fn: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  async function inspect(confirmed = false) {
    if (confirmed && !(await confirmBotPageClose(p.id, 'delete'))) return
    const next = await api.delete(p.id, confirmed)
    setCheck(next)
    if (next.status === 'blocked' && !next.candidates.some((c) => c.id === target))
      setTarget(next.candidates[0]?.id ?? '')
    if (next.status !== 'deleted') return
    forgetBotEdits(p.id)
    await useOwnerProfiles.getState().load()
    useOwnerMemory.setState(({ entries }) => {
      const next = { ...entries }
      delete next[p.id]
      return { entries: next }
    })
    useUIStore.getState().showPanel('bots')
    const desk = ownerDeskConversation(p.id)
    const agent = useAgentStore.getState()
    if (agent.conversations[desk] && !agent.conversations[desk].archivedAt)
      await agent.archiveConversation(desk)
  }
  async function resolve(rows: Array<{ id: string; revision: number }>, recipient: string | null) {
    try {
      for (const a of rows) await api.resolveBlocker(p.id, a.id, a.revision, recipient)
    } finally {
      await inspect()
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>删除 Bot</legend>
      {!check && <button onClick={() => void run(() => inspect())}>删除 Bot…</button>}
      {check?.status === 'blocked' && (
        <>
          <h3>批量改派向导</h3>
          <p>还有 {check.affairs.length} 件未完成交办。可改派给同项目启用的 Bot，或逐件关闭。</p>
          <label>
            接手 Bot{' '}
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {!check.candidates.length && <option value="">暂无可接手的 Bot</option>}
              {check.candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {recipient && (
            <p>
              接手后按「{full ? '全局完全访问' : OWNER_LEVEL_LABELS[recipient.level]}
              」运行。保留交办记录和产物，不移交私人记忆。
            </p>
          )}
          <button disabled={!target} onClick={() => void run(() => resolve(check.affairs, target))}>
            全部改派
          </button>
          {check.affairs.map((a) => (
            <div key={a.id} className="own-settings-row">
              <span>{a.title}</span>
              <button disabled={!target} onClick={() => void run(() => resolve([a], target))}>
                改派
              </button>
              <button onClick={() => void run(() => resolve([a], null))}>关闭这件交办</button>
            </div>
          ))}
          <button onClick={() => void run(() => inspect())}>重新检查</button>
        </>
      )}
      {check?.status === 'ready' && (
        <>
          <p>
            确认删除「{p.name}」？主聊天将归档只读，历史交办保留署名。描述和记忆可在 30
            天内恢复，到期自动清理。
          </p>
          <button onClick={() => void run(() => inspect(true))}>确认删除 Bot</button>
        </>
      )}
      {check && <button onClick={() => setCheck(undefined)}>取消</button>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}

export function ArchivedDesk({ messages }: { messages: AgentMessage[] }) {
  return (
    <section aria-label="主聊天只读归档">
      <h3>主聊天 · 只读归档</h3>
      {messages.length ? (
        messages.map((m) => (
          <p key={m.id}>
            <b>{m.role === 'user' ? '你' : m.role === 'assistant' ? 'Bot' : '系统'}</b> ·{' '}
            {processRecordText(m)}
          </p>
        ))
      ) : (
        <p>没有主聊天记录。</p>
      )}
    </section>
  )
}

export function DeletedOwners({ projectOnly = false }: { projectOnly?: boolean }) {
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const deletedNames = useOwnerProfiles((s) => s.deletedNames)
  const [expanded, setExpanded] = useState(false)
  const [items, setItems] = useState<DeletedOwner[]>([])
  const [history, setHistory] = useState<{ id: string; messages: AgentMessage[] }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const api = window.cclinkStudio.ownerProfiles
  useEffect(() => {
    let live = true
    void api
      .deleted()
      .then((v) => live && setItems(v))
      .catch((e) => live && setError(String(e)))
    return () => {
      live = false
    }
  }, [api, deletedNames])
  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const visible = projectOnly
    ? items.filter(
        (p) =>
          homeMatches(p.workspaceHome, active, spaces) ||
          (active.kind === 'local' && p.projectPath === active.path),
      )
    : items
  const records = (
    <section className="own-set" aria-label="已删除 Bot">
      {!projectOnly && <h3>已删除 Bot</h3>}
      {!visible.length && <p>没有可恢复的 Bot。</p>}
      {visible.map((p) => (
        <div key={p.id}>
          <p>
            {p.name} · {homeLabel(p.workspaceHome)} · 保留至{' '}
            {new Date(p.expiresAt).toLocaleString()}
          </p>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const desk = ownerDeskConversation(p.id)
                let chat: AgentConversationState | undefined =
                  useAgentStore.getState().conversations[desk]
                if (!chat) {
                  if (!p.projectPath) throw Error('原项目不可用，无法读取主聊天记录')
                  const snapshot = await window.cclinkStudio.workspaceState.get(
                    p.projectPath,
                    getWorkspaceStateOwnerKey(),
                  )
                  chat = normalizeConversationSnapshot(snapshot.sections.agentConversations)
                    ?.conversations[desk]
                }
                setHistory({ id: p.id, messages: chat?.messages ?? [] })
              })
            }
          >
            查看主聊天归档
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api.restore(p.id)
                await useOwnerProfiles.getState().load()
                setItems(await api.deleted())
                setHistory(undefined)
                const desk = await openOwnerDesk(p.id)
                if (desk) {
                  if (useAgentStore.getState().conversations[desk]?.archivedAt)
                    await useAgentStore.getState().restoreArchivedConversation(desk)
                  useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
                  openOwnerSettings(p.id)
                }
              })
            }
          >
            恢复 Bot
          </button>
          {history?.id === p.id && <ArchivedDesk messages={history.messages} />}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  )
  if (!projectOnly) return records
  return (
    <div className="bot-recycle">
      <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '⌄' : '›'} 已删除 Bot · {visible.length}
      </button>
      {expanded && records}
    </div>
  )
}
