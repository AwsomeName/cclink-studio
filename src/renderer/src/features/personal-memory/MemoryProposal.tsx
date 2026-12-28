import { useEffect, useState } from 'react'
import { create } from 'zustand'
import {
  pendingMemory,
  type MemoryView,
  type MemoryReview,
  type Folder,
} from '@shared/personal-memory'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { RepoDraft } from './GithubPanel'
import './memory.css'

export const useMemoryLink = create<{
  id?: string
  pendingCount: number
  sequence?: number
  settingsReturnDraft?: { account: string; draft: RepoDraft }
}>(() => ({
  pendingCount: 0,
}))
export function updateMemoryBadge(view: MemoryView) {
  const { sequence } = useMemoryLink.getState()
  if (view.sequence && sequence && view.sequence < sequence) return
  useMemoryLink.setState({ pendingCount: pendingMemory(view).count, sequence: view.sequence })
}

export function refreshMemoryPendingBadge(): void {
  if (!window.cclinkStudio?.personalApp?.memory) return
  void window.cclinkStudio.personalApp
    .memory({ op: 'list' })
    .then((res) => {
      if (!('view' in res)) return
      updateMemoryBadge(res.view)
    })
    .catch(() => {})
}
export function scope(f: Folder) {
  return [
    f.search ? 'Agent 可搜索，可能发送给模型' : 'Agent 不可搜',
    f.github ? '同步到 GitHub' : '',
    f.cloudflare ? '同步到 Cloudflare 手机阅读页' : '',
    f.knowledge ? '正文与搜索词发往 Cloudflare 知识库' : '',
    !f.github && !f.cloudflare && !f.knowledge ? '仅本机' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function MemoryProposal({ conversation }: { conversation: string }) {
  const session = useAgentStore((s) => s.conversations[conversation])
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const ref = session?.runtime?.workspaceRef
  const run =
    ref?.kind === 'local' &&
    active.kind === 'local' &&
    active.path === ref.path &&
    !session?.activeRunId
      ? session?.lastRunId
      : undefined
  const [review, set] = useState<MemoryReview>()
  useEffect(() => {
    let live = true
    set(undefined)
    if (!run || !window.cclinkStudio?.personalApp?.memory) return
    void window.cclinkStudio.personalApp
      .memory({ op: 'review', run, conversation })
      .then((r) => {
        if (live && 'review' in r) set(r.review)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [run, conversation, active])
  if (!review || !run) return null
  return (
    <div className="pm pm-proposal">
      {review.uses.map((u, i) => (
        <button
          key={i}
          onClick={() => {
            useMemoryLink.setState({ id: u.id })
            useAppPageStore.getState().openMemory(u.id)
          }}
        >
          {u.mode} · {u.title} v{u.version}
        </button>
      ))}
      {review.proposal && (
        <Candidate
          key={review.proposal.ticket}
          review={review}
          conversation={conversation}
          run={run}
          done={() => set(undefined)}
        />
      )}
    </div>
  )
}
function Candidate({
  review,
  conversation,
  run,
  done,
}: {
  review: MemoryReview
  conversation: string
  run: string
  done: () => void
}) {
  const p = review.proposal!
  const [text, body] = useState(p.text)
  const [title, name] = useState(p.text.split('\n')[0].slice(0, 60))
  const [folder, move] = useState(review.folders[0])
  const [local, limit] = useState(true)
  const [error, notify] = useState('')
  async function submit(yes: boolean) {
    const reply = await window.cclinkStudio.personalApp.memory({
      op: 'decide',
      conversation,
      run,
      ticket: p.ticket,
      revision: review.revision,
      draft: yes
        ? {
            title,
            text,
            folder: folder.id,
            enabled: true,
            inject: false,
            workspace: local ? review.workspace : null,
            agent: null,
          }
        : null,
    })
    if ('error' in reply) notify(reply.error)
    else {
      if (yes) refreshMemoryPendingBadge()
      done()
    }
  }
  return (
    <section>
      <strong>记忆提议 · {p.source}</strong>
      <input
        aria-label="记忆标题"
        value={title}
        maxLength={80}
        onChange={(e) => name(e.target.value)}
      />
      <textarea aria-label="提议内容" value={text} onChange={(e) => body(e.target.value)} />
      <div className="pm-row">
        <select
          aria-label="归入文件夹"
          value={folder.id}
          onChange={(e) => move(review.folders.find((f) => f.id === e.target.value)!)}
        >
          {review.folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <select
          aria-label="项目范围"
          value={local ? 'local' : 'all'}
          onChange={(e) => limit(e.target.value === 'local')}
        >
          <option value="local">仅当前项目</option>
          <option value="all">所有本地项目</option>
        </select>
      </div>
      <small>{scope(folder)} · 不自动注入</small>
      {error && <p role="alert">{error}</p>}
      <div className="pm-row">
        <button onClick={() => void submit(false)}>拒绝</button>
        {!folder.search && <small>保存后该文件夹目前不可搜</small>}
        <button className="primary" onClick={() => void submit(true)}>
          确认保存
        </button>
      </div>
    </section>
  )
}
