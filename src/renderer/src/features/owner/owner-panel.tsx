import { DeskRevisionCard } from './desk-revision-card'
import { useOwnerShared } from './owner-view-store'
import { ResearchView } from './research-view'
import { AffairProcessRecord } from './affair-process-record'
import { OwnerHome, type HomeView, type PatchComposeDraft } from './owner-home'
import { AffairOwnerBar, NewOwnerForm, OwnerBoard, finishNewOwner } from './owner-people'
import { AffairHomeBar } from './affair-home-bar'
import { AffairSlotBar } from './affair-slot-bar'
import { useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { refreshAffair } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useOwners, loadDirectories } from './owner-store'
import { brief, next, verify, type Affair } from './affair'
import { dispatch, reconcile, session } from './owner-agent'
import { persistConversationWorkspaceByKey, useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { createConversationRunController as controller } from '../agent-conversations/conversation-run-controller'
import type { Tab } from '../../types'
import {
  fillAffairTabTitles,
  finishNewAffair,
  openOwnerAffair,
  openOwnerHome,
  discussAffair,
  type OwnerHomeView,
} from './owner-workbench'
import './owner.css'

/** Older conversation inputs can survive in workspace state. Keep their text available for explicit reuse after reassignment. */
function UnsentAffairDrafts({ a, tab }: { a: Affair; tab: Tab }) {
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    let current = true
    void useAgentStore
      .getState()
      .loadAffairHistory(a.id)
      .catch(() => {
        if (current) setLoadError('旧交办草稿读取失败，可重新打开交办页重试。')
      })
    return () => {
      current = false
    }
  }, [a.id])
  const transient = useOwnerShared((s) => s.drafts[a.id]?.text)
  const chat = useAgentStore((s) => s.conversations[session(a, 'chat')]?.input)
  const coordinator = useAgentStore((s) => s.conversations[session(a, 'main')]?.input)
  const drafts = [...new Set([transient, chat, coordinator, tab.ownerDraft?.text].filter(Boolean))]
  async function clearDraft(text: string) {
    const agent = useAgentStore.getState()
    setLoadError('')
    const ids = [session(a, 'chat'), session(a, 'main')].filter(
      (id) => agent.conversations[id]?.input === text,
    )
    for (const id of ids) agent.setInput('', id)
    try {
      if (ids.length) await persistConversationWorkspaceByKey(null)
      const shared = useOwnerShared.getState()
      if (shared.drafts[a.id]?.text === text) shared.setDraft(a.id, '')
      const tabs = useTabStore.getState()
      if (tabs.tabs.find((item) => item.id === tab.id)?.ownerDraft?.text === text)
        tabs.setOwnerDraft(tab.id, null)
    } catch {
      for (const id of ids)
        if (useAgentStore.getState().conversations[id]?.input === '') agent.setInput(text, id)
      setLoadError('旧草稿清除未保存，可重试。')
    }
  }
  return drafts.length ? (
    <details>
      <summary>有未发送的交办草稿，可复制到主聊天</summary>
      {drafts.map((draft, i) => (
        <div key={i}>
          <pre>{draft}</pre>
          <button onClick={() => void clearDraft(draft!)}>清除这份草稿</button>
        </div>
      ))}
      {loadError && <p role="alert">{loadError}</p>}
    </details>
  ) : loadError ? (
    <p role="alert">{loadError}</p>
  ) : null
}

function Inspector({ a, back }: { a: Affair; back: () => void }) {
  const save = useOwners((s) => s.save),
    [note, setNote] = useState('')
  const worker = useAgentStore((s) => s.conversations[session(a, 'a')]),
    permissions = useAgentStore((s) => s.pendingConfirmations)
  const [draft, setDraft] = useState(a.sources.map((s) => s.text)),
    [status, action] = next(a)
  const running = !!a.attempt || !!worker?.loading,
    locked = running || !!a.result
  const apply = (v: Affair) => {
    if (!save(v)) return
    if (
      v.confirmed &&
      !v.sources.some((s) => !s.text.trim()) &&
      v.method === 'agent' &&
      !v.attempt &&
      !v.result
    )
      void dispatch(v)
  }
  function localDeliver(v: Affair) {
    try {
      const result = verify(
        v,
        v.sources.map((s, i) => ({ index: i + 1, quote: s.text.trim().slice(0, 500) })),
      )
      save({ ...v, result, method: 'local', issue: '' })
    } catch (e) {
      setNote(String(e))
    }
  }
  return (
    <>
      <article>
        <button onClick={back}>‹ 我的事务</button>
        <h1>{a.title}</h1>
        <button disabled={!a.ownerId} onClick={() => void discussAffair(a.id)}>
          在主聊天中讨论/修订
        </button>
        <p>{a.goal}</p>
        <div className="own-call">
          <small>{worker?.loading && a.attempt ? '进行中' : status}</small>
          <h2>{worker?.loading && a.attempt ? '执行会话 A 正在选取原文' : action}</h2>
        </div>
        <h3>交付条件</h3>
        <p>每份材料各选一条摘录，保留来源名。逐字匹配原文后生成简报。</p>
        {!a.confirmed && (
          <div className="own-actions">
            <button
              className="own-primary"
              onClick={() => apply({ ...a, confirmed: true, method: 'agent' })}
            >
              确认交办 · 由 A 选摘
            </button>
            <button onClick={() => apply({ ...a, confirmed: true, method: 'local' })}>
              仅在本机汇编摘录
            </button>
          </div>
        )}
        <small>
          {a.method === 'local'
            ? '本机汇编使用每份材料的开头（最多 500 字），不会调用 Agent。'
            : '由 A 选摘：补齐后提交给当前配置的 Studio Agent；沿用其运行权限。'}
        </small>
        {a.attempt && worker?.loading && (
          <button
            onClick={async () => {
              const r = await controller({ conversationId: session(a, 'a') }).abort()
              if (r.status === 'failed') setNote(r.error)
            }}
          >
            停止本次执行
          </button>
        )}
        <h3>所需材料</h3>
        {a.sources.map((s, i) => (
          <label className="own-source" key={i}>
            <b>
              {i + 1}. {s.name}
            </b>
            <small>{s.text ? '已保存' : '待提供'}</small>
            {a.confirmed && !locked ? (
              <>
                <textarea
                  aria-label={s.name}
                  value={draft[i]}
                  maxLength={4000}
                  placeholder="粘贴允许用于本次简报的原文"
                  onChange={(e) => setDraft(draft.map((v, j) => (i === j ? e.target.value : v)))}
                />
                <small>也可导入 TXT / Markdown · 最多 4,000 字</small>
                <input
                  type="file"
                  aria-label={'导入 ' + s.name}
                  accept=".txt,.md,.markdown,text/plain,text/markdown"
                  onChange={async (e) => {
                    const f = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (!f) return
                    try {
                      if (f.size > 16000 || !/[.](txt|md|markdown)$/i.test(f.name))
                        throw Error('请选择不超过 16 KB 的纯文本或 Markdown 文件。')
                      const text = new TextDecoder('utf-8', { fatal: true }).decode(
                        await f.arrayBuffer(),
                      )
                      if (!text.trim() || text.length > 4000 || text.includes('\0'))
                        throw Error('需要 1 至 4,000 字的 UTF-8 原文；请选取相关段落。')
                      setDraft((prev) => prev.map((v, j) => (j === i ? text : v)))
                      setNote('已载入 ' + f.name + '，请检查后保存材料。')
                    } catch (err) {
                      setNote(String(err))
                    }
                  }}
                />
              </>
            ) : s.text ? (
              <details>
                <summary>原文</summary>
                {s.text}
              </details>
            ) : null}
          </label>
        ))}
        {a.confirmed && !locked && (
          <div className="own-actions">
            <button
              className="own-primary"
              disabled={
                draft.every((v, i) => v === a.sources[i].text) &&
                !a.issue &&
                !(a.method === 'local' && a.sources.every((s) => s.text))
              }
              onClick={() => {
                const v = {
                  ...a,
                  issue: '',
                  sources: a.sources.map((s, i) => ({ ...s, text: draft[i].trim() })),
                }
                if (v.method === 'local' && v.sources.every((s) => s.text)) localDeliver(v)
                else apply(v)
              }}
            >
              {a.issue ? '重新核对并提交' : '保存材料并继续'}
            </button>
            {a.issue && a.sources.every((s) => s.text) && (
              <button onClick={() => localDeliver(a)}>改用已保存原文在本机汇编</button>
            )}
          </div>
        )}
        {a.result && (
          <section>
            <h3>摘录简报</h3>
            <pre>{brief(a)}</pre>
            <button
              onClick={async () => {
                try {
                  const target = await window.cclinkStudio.dialog.showSaveDialog({
                    title: '导出摘录简报',
                    defaultPath: '摘录简报.md',
                    filters: [{ name: 'Markdown', extensions: ['md'] }],
                  })
                  if (target.canceled || !target.filePath) return
                  await window.cclinkStudio.fs.saveMarkdownDocumentAs({
                    targetPath: target.filePath,
                    content: brief(a),
                  })
                  setNote('已保存：' + target.filePath)
                } catch (e) {
                  setNote('导出失败：' + String(e))
                }
              }}
            >
              导出 Markdown
            </button>
          </section>
        )}
      </article>
      <aside>
        <AffairProcessRecord a={a} />
        {permissions
          .filter(
            (r) => r.conversationId === session(a, 'main') || r.conversationId === session(a, 'a'),
          )
          .map((r) => (
            <div key={r.id}>
              <strong>工具请求 · {r.toolName}</strong>
              {r.summary.map((s, i) => (
                <p key={i}>
                  {s.label}：{s.value}
                </p>
              ))}
              {[false, true].map((v) => (
                <button
                  key={String(v)}
                  onClick={async () => {
                    try {
                      await window.cclinkStudio.agent.resolveToolConfirmation(r.id, v, false)
                      useAgentStore.getState().removePendingConfirmation(r.id)
                    } catch (e) {
                      setNote(String(e))
                    }
                  }}
                >
                  {v ? '仅允许这次' : '拒绝'}
                </button>
              ))}
            </div>
          ))}
        {note && <p role="alert">{note}</p>}
      </aside>
    </>
  )
}
/**
 * Keeps Owner running whatever is on screen: loads the affair directories once and reconciles
 * dispatches that were in flight. Renders nothing.
 */
export function OwnerBackground() {
  const items = useOwners((s) => s.items)
  const tabs = useTabStore((s) => s.tabs)
  useEffect(() => fillAffairTabTitles(items), [items, tabs])
  useEffect(() => {
    void loadDirectories()
    void useOwnerProfiles.getState().load()
    return window.cclinkStudio.ownerDirectories.onChanged((id) => void refreshAffair(id))
  }, [])
  useEffect(() => {
    return window.cclinkStudio.ownerMemory.onChanged(
      (id) => void useOwnerMemory.getState().load(id),
    )
  }, [])
  useEffect(() => {
    if (!items.some((a) => a.attempt)) return
    let pending = false
    const handle = setInterval(async () => {
      if (pending) return
      pending = true
      try {
        for (const a of useOwners.getState().items) if (a.attempt) await reconcile(a)
      } finally {
        pending = false
      }
    }, 1200)
    return () => clearInterval(handle)
  }, [items])
  return null
}
/** The center of an Owner workbench Tab: one affair, or Owner's home (list, new, settings). */
export function OwnerTabView({ tab }: { tab: Tab }) {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const affairId = tab.ownerAffair?.affairId
  const items = useOwners((s) => s.items),
    loaded = useOwners((s) => s.loaded),
    error = useOwners((s) => s.error)
  const a = affairId ? items.find((x) => x.id === affairId) : undefined
  const home = tab.ownerAffair?.home
  const [view, setView] = useState<HomeView>(() => homeView(home))
  useEffect(() => setView(homeView(home)), [home])
  // 新建事务, 我的事务 and Bot 设置 are separate Tabs: moving to another one opens its Tab, so a
  // draft in this one is kept and the Tab's title always says what it shows.
  const go = (next: HomeView) => {
    const target = next.kind === 'list' ? 'list' : next.kind
    if (target === (home ?? 'list')) setView(next)
    else openOwnerHome(target)
  }
  // Only the active Tab's view is mounted, so the form's draft is kept on the Tab itself.
  const tabId = tab.id
  const patchDraft = useCallback<PatchComposeDraft>(
    (patch) => {
      const store = useTabStore.getState()
      if (!patch) return store.setOwnerDraft(tabId, null)
      const latest = store.tabs.find((t) => t.id === tabId)?.ownerDraft
      store.setOwnerDraft(tabId, { text: '', ownerId: '', home: null, ...latest, ...patch })
    },
    [tabId],
  )
  const setSel = (id: string) => openOwnerAffair(id)
  if (tab.ownerAffair?.ownerId)
    return (
      <section className="owner-dialog owner-host-tab" aria-label="Bot 看板">
        <OwnerBoard ownerId={tab.ownerAffair.ownerId} />
      </section>
    )
  if (tab.ownerAffair?.home === 'new-owner')
    return (
      <section className="owner-dialog owner-host-tab" aria-label="新建 Bot">
        <NewOwnerForm done={(id) => finishNewOwner(tab.id, id)} />
      </section>
    )
  return (
    <section className="owner-dialog owner-host-tab" aria-label="交办">
      {error && <p role="alert">{error}</p>}
      {affairId ? (
        a ? (
          a.research ? (
            <div className="own-affair-page" key={a.id}>
              <div className="own-owner-bar">
                <b>{a.title}</b>
                <button disabled={!a.ownerId} onClick={() => void discussAffair(a.id)}>
                  在主聊天中讨论/修订
                </button>
              </div>
              <UnsentAffairDrafts a={a} tab={tab} />
              <DeskRevisionCard a={a} />
              <AffairOwnerBar a={a} />
              <AffairHomeBar a={a} />
              <AffairSlotBar a={a} />
              <div className="own-detail own-work own-tab-work">
                <ResearchView a={a} part="center" />
              </div>
              <section className="own-affair-discussion" aria-label="交办沟通">
                <h3>交办沟通</h3>
                <ResearchView a={a} part="officer" />
              </section>
              <AffairProcessRecord a={a} />
            </div>
          ) : (
            <div className="own-detail">
              <Inspector a={a} key={a.id} back={() => openOwnerHome('list')} />
            </div>
          )
        ) : (
          <p className="own-tab-empty">
            {loaded ? '这件事务已不在 Owner 事务目录里。' : '读取中…'}
          </p>
        )
      ) : (
        <OwnerHome
          items={items}
          active={active}
          view={view}
          setView={go}
          open={setSel}
          begin={(id) => finishNewAffair(tab.id, id)}
          draft={tab.ownerDraft}
          patchDraft={patchDraft}
          embedded
        />
      )}
    </section>
  )
}
function homeView(home: OwnerHomeView | undefined): HomeView {
  return home === 'new'
    ? { kind: 'new' }
    : home === 'settings'
      ? { kind: 'settings' }
      : { kind: 'list', filter: 'all' }
}
