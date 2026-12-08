import { AffairBoardSelection } from './affair-board-selection'
import { useAffairSelection } from './use-affair-selection'
import { sameHome } from '@shared/owner/affair'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  OWNER_COLORS,
  OWNER_LEVEL_LABELS,
  OWNER_LEVELS,
  type OwnerLevel,
  type OwnerProfile,
} from '@shared/owner/profile'
import type { AgentRoleSummary } from '@shared/agent-role'
import { useOwners } from './owner-store'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import type { MemoryEntry } from '@shared/owner/memory'
import { activeWork, subscribeWork } from './research-work'
import { blockedOnYou, useBotRuntimeState } from './owner-signals'
import { groupOf } from './owner-status'
import { AffairCard } from './owner-affair-card'
import { newAffairFor, openOwnerBoard } from './owner-workbench'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { ownerDeskConversation } from '@shared/owner/profile'
import type { Affair } from './affair'
import { homeLabel } from './affair-home'
import {
  PAUSED_BY_USER,
  disableOwner,
  pauseAffair,
  reassignAffair,
  resumeAffair,
} from './owner-affair-actions'

// Owner as a long-lived responsible party (ADR 0038; design: docs/design/owner-first-slice-2026-12-03,
// plan: docs/features/owner-slice-1-development-plan.md). Profiles are written only by the main
// process; these views mirror them and send commands.

export function OwnerAvatar({ p, size = 18 }: { p: Pick<OwnerProfile, 'avatar'>; size?: number }) {
  return (
    <span
      className={'own-avatar own-avatar-' + p.avatar.color}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.58) }}
      aria-hidden
    >
      {p.avatar.glyph}
    </span>
  )
}

/**
 * Permission levels take effect in slice 2 (ADR 0041). Until then they are not shown at all, so no
 * one reads a visible safety control that does not yet act (docs/design/owner-im-2026-12-04 Q5).
 */
const LEVELS_VISIBLE = false

const LEVEL_NOTES: Record<OwnerLevel, string> = {
  full: '可以直接运行脚本、远程执行、删除事务目录里的文件，不再逐个问你；每一次都留记录，可以一键降级。',
  delegate: '本来要问你的，先由 Bot 判断并写理由；你同时看到同一张卡，你先答就以你为准。',
  edits: '改事务里的文件不问你，运行命令要问。',
  ask: '每个需要权限的动作都问你。',
}

/** 新建 Owner: a center Tab, so the conversation on the right is not interrupted. */
export function NewOwnerForm({ done }: { done: (id: string) => void }) {
  const create = useOwnerProfiles((s) => s.create)
  const [name, setName] = useState('')
  const [glyph, setGlyph] = useState('')
  const [color, setColor] = useState<(typeof OWNER_COLORS)[number]>('blue')
  const [roles, setRoles] = useState<AgentRoleSummary[]>([])
  const [role, setRole] = useState('')
  const [duty, setDuty] = useState('')
  const [level, setLevel] = useState<OwnerLevel>('full')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    void window.cclinkStudio.agent
      .listRoles()
      .then((list) => setRoles(list.filter((r) => !r.archived && r.isLatest)))
      .catch(() => setRoles([]))
  }, [])
  const shownGlyph = glyph.trim() || name.trim().slice(0, 1) || '◉'
  async function submit() {
    if (!name.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      const chosen = roles.find((r) => r.roleId === role)
      const p = await create({
        name: name.trim(),
        avatar: { glyph: shownGlyph, color },
        roleRef: chosen ? { roleId: chosen.roleId, version: chosen.version } : null,
        duty: duty.trim(),
        level,
      })
      done(p.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="own-detail own-home own-home-embedded">
      <main className="own-home-main own-people-form">
        <h1>新建 Bot</h1>
        <p className="own-lead">
          Bot 像员工一样长期负责事务：可以同时负责多件事，记得你的要求，只在需要你决定时找你。
          设了固定角色，它就是“员工”。
        </p>
        <label>
          名字
          <input
            autoFocus
            aria-label="Bot 名字"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：研究员"
          />
        </label>
        <div className="own-people-row">
          <span>头像</span>
          <OwnerAvatar p={{ avatar: { glyph: shownGlyph, color } }} size={28} />
          <input
            aria-label="头像文字"
            className="own-people-glyph"
            value={glyph}
            maxLength={2}
            onChange={(e) => setGlyph(e.target.value)}
            placeholder={name.trim().slice(0, 1) || '字'}
          />
          {OWNER_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={'颜色 ' + c}
              aria-pressed={color === c}
              className={'own-avatar own-avatar-' + c + (color === c ? ' chosen' : '')}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <label>
          固定角色（可选，设了就是“员工”）
          <select aria-label="固定角色" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">不设角色</option>
            {roles.map((r) => (
              <option key={r.roleId} value={r.roleId}>
                {r.label} · v{r.version}
              </option>
            ))}
          </select>
        </label>
        <label>
          一句话职责
          <input
            aria-label="一句话职责"
            value={duty}
            maxLength={300}
            onChange={(e) => setDuty(e.target.value)}
            placeholder="例如：调研开源芯片，交付带出处的简报"
          />
        </label>
        {LEVELS_VISIBLE && (
          <fieldset className="own-people-levels">
            <legend>
              权限级别 · 只有你能改 <span className="own-tag">第二刀启用</span>
            </legend>
            {OWNER_LEVELS.map((l) => (
              <label key={l} className={level === l ? 'chosen' : ''}>
                <input
                  type="radio"
                  name="owner-level"
                  checked={level === l}
                  onChange={() => setLevel(l)}
                />
                <b>
                  {OWNER_LEVEL_LABELS[l]}
                  {l === 'full' ? ' · 默认' : ''}
                </b>
                <small>{LEVEL_NOTES[l]}</small>
              </label>
            ))}
            <small className="own-people-floor">
              级别先保存下来，第二刀才生效；在此之前，Bot 的会话仍按现有权限规则运行。
              任何级别都会停下来问你：付款、验证码 / 扫码 /
              签名、账号与权限变更、没在约定里确认过内容的公开发布或发送、事务范围以外的删除、修改它自己的权限。
            </small>
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="own-people-actions">
          <button className="own-primary" disabled={!name.trim() || saving} onClick={submit}>
            {saving ? '正在创建…' : '创建并打开看板'}
          </button>
        </div>
      </main>
    </div>
  )
}

type BoardTab = 'audit' | 'memory' | 'description'

/** Name, avatar and duty of an existing Bot; 新建 gives generated ones (bot-create.ts). */
function ProfileEditor({ p, done }: { p: OwnerProfile; done: () => void }) {
  const update = useOwnerProfiles((s) => s.update)
  const [name, setName] = useState(p.name)
  const [glyph, setGlyph] = useState(p.avatar.glyph)
  const [color, setColor] = useState(p.avatar.color)
  const [duty, setDuty] = useState(p.duty)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const shownGlyph = glyph.trim() || name.trim().slice(0, 1) || '◉'
  async function save() {
    if (!name.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      await update(p.id, {
        name: name.trim(),
        avatar: { glyph: shownGlyph, color },
        roleRef: p.roleRef,
        duty: duty.trim(),
        level: p.level,
      })
      // The main chat is titled after the Bot; follow the new name.
      const desk = ownerDeskConversation(p.id)
      if (useAgentStore.getState().conversations[desk]?.title === p.name + ' · 主聊天')
        useAgentStore.getState().renameConversation(desk, name.trim() + ' · 主聊天')
      done()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="own-people-form own-profile-edit" aria-label="改名字和头像">
      <label>
        名字
        <input
          autoFocus
          aria-label="Bot 名字"
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save()
            if (e.key === 'Escape') done()
          }}
        />
      </label>
      <div className="own-people-row">
        <span>头像</span>
        <OwnerAvatar p={{ avatar: { glyph: shownGlyph, color } }} size={28} />
        <input
          aria-label="头像文字"
          className="own-people-glyph"
          value={glyph}
          maxLength={2}
          onChange={(e) => setGlyph(e.target.value)}
        />
        {OWNER_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={'颜色 ' + c}
            aria-pressed={color === c}
            className={'own-avatar own-avatar-' + c + (color === c ? ' chosen' : '')}
            onClick={() => setColor(c)}
          />
        ))}
      </div>
      <label>
        一句话职责
        <input
          aria-label="一句话职责"
          value={duty}
          maxLength={300}
          onChange={(e) => setDuty(e.target.value)}
          placeholder="例如：调研开源芯片，交付带出处的简报"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="own-people-actions">
        <button
          className="own-primary"
          disabled={!name.trim() || saving}
          onClick={() => void save()}
        >
          {saving ? '正在保存…' : '保存'}
        </button>
        <button onClick={done}>取消</button>
      </div>
    </section>
  )
}

/** Pauses every unfinished affair the employee holds; new ones handed over still start. */
async function pauseEmployee(ownerId: string) {
  for (const a of useOwners.getState().items)
    if (a.ownerId === ownerId && a.directory && !a.paused && a.research?.phase !== 'done')
      await pauseAffair(a, PAUSED_BY_USER)
}
async function resumeEmployee(ownerId: string) {
  for (const a of useOwners.getState().items)
    if (a.ownerId === ownerId && a.paused?.reason.startsWith(PAUSED_BY_USER)) await resumeAffair(a)
}

export function BotRuntimeBadge({ profile }: { profile: OwnerProfile }) {
  const state = useBotRuntimeState(profile)
  return (
    <span className="own-tag" data-bot-state={state.kind}>
      {state.label}
    </span>
  )
}

/**
 * An employee's board (docs/design/owner-im-2026-12-04 §5): one card per affair, grouped by what
 * it needs, so its state, blocker, sources and files show without opening it. Memory and the
 * description sit below. Affair facts are read from the affairs; nothing is copied here.
 */
export function OwnerBoard({ ownerId }: { ownerId: string }) {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const profiles = useOwnerProfiles((s) => s.items)
  const loaded = useOwnerProfiles((s) => s.loaded)
  const setStatus = useOwnerProfiles((s) => s.setStatus)
  const p = profiles.find((x) => x.id === ownerId)
  const affairs = useOwners((s) => s.items).filter((a) => a.ownerId === ownerId)
  const [tab, setTab] = useState<BoardTab>('memory')
  const memory = useOwnerMemory((s) => s.entries[ownerId])
  const pendingRules = pendingMemory(memory)
  useEffect(() => {
    void useOwnerMemory.getState().load(ownerId)
  }, [ownerId])
  const [description, setDescription] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (tab !== 'description' || !p) return
    void window.cclinkStudio.ownerProfiles
      .description(p.id)
      .then(setDescription)
      .catch((e) => setDescription('读取失败：' + String(e)))
  }, [tab, p])
  const byUpdate = [...affairs].sort((x, y) => y.updated - x.updated)
  const waiting = byUpdate.filter((a) => blockedOnYou(a, active.has(a.id)))
  const open = byUpdate.filter(
    (a) => !waiting.includes(a) && groupOf(a, active.has(a.id)) !== 'done',
  )
  const delivered = byUpdate
    .filter((a) => !waiting.includes(a) && groupOf(a, active.has(a.id)) === 'done')
    .slice(0, 6)
  const selection = useAffairSelection(
    p ? [...waiting, ...open, ...delivered] : [],
    ownerId + '/' + tab,
  )
  if (!p) return <p className="own-tab-empty">{loaded ? '这个 Bot 已不存在。' : '读取中…'}</p>
  const pausable = affairs.some((a) => a.directory && !a.paused && a.research?.phase !== 'done')
  const paused = affairs.some((a) => a.paused?.reason.startsWith(PAUSED_BY_USER))
  const role = p.roleRef ? '角色 · v' + p.roleRef.version : null
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    void fn()
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }
  const section = (label: string, list: Affair[], empty: string, key: string) => (
    <section className="own-people-sec" aria-label={label} data-board-section={key}>
      <h2>
        {label} · {list.length}
      </h2>
      {list.length ? (
        <div className="own-card-grid">
          {list.map((a) => (
            <AffairCard key={a.id} a={a} owner={p} selection={selection} />
          ))}
        </div>
      ) : (
        <small className="own-side-note">{empty}</small>
      )}
    </section>
  )
  return (
    <div className="own-detail own-people-board" data-owner-board={p.id}>
      <div className="own-people-top">
        <header className="own-people-head">
          <OwnerAvatar p={p} size={44} />
          <div className="own-people-title">
            <h1>
              {p.name} 的看板
              {role && <span className="own-tag own-tag-role">{role}</span>}
              <BotRuntimeBadge profile={p} />
              {LEVELS_VISIBLE && (
                <span className="own-tag" title="第二刀启用">
                  {OWNER_LEVEL_LABELS[p.level]}
                </span>
              )}
            </h1>
            <div className="own-people-meta">
              <span>{p.duty || '还没写职责'}</span>
              <span>· 所在项目：{homeLabel(p.workspaceHome)}</span>
            </div>
          </div>
          <div className="own-flex" />
          <div className="own-people-head-actions">
            {p.status === 'active' && (
              <button className="own-primary" onClick={() => newAffairFor(p.id)}>
                ＋ 给{p.name}派活
              </button>
            )}
            {p.status === 'active' && (pausable || paused) && (
              <details className="own-desk-menu">
                <summary aria-label="看板更多操作">⋯</summary>
                <div>
                  <button
                    disabled={busy}
                    title={
                      pausable
                        ? '暂停他手上所有没做完的事：不派新工作，正在跑的也停下。新交给他的事照常开始。'
                        : '恢复你暂停的事，他会先核对，不重做已做完的部分。'
                    }
                    onClick={() =>
                      run(() => (pausable ? pauseEmployee(p.id) : resumeEmployee(p.id)))
                    }
                  >
                    {pausable ? '暂停名下全部交办' : '恢复名下已暂停交办'}
                  </button>
                </div>
              </details>
            )}
            <button
              className="own-quiet"
              aria-expanded={editing}
              onClick={() => setEditing(!editing)}
            >
              改名字和头像
            </button>
            <button
              className="own-quiet"
              disabled={busy}
              onClick={() =>
                run(() => (p.status === 'active' ? disableOwner(p.id) : setStatus(p.id, 'active')))
              }
            >
              {p.status === 'active' ? '停用' : '恢复启用'}
            </button>
          </div>
        </header>
        {editing && <ProfileEditor key={p.id} p={p} done={() => setEditing(false)} />}
        {error && <p role="alert">{error}</p>}
        {!!pendingRules.length && (
          <section className="own-habits" aria-label="他记得的习惯（需你确认）">
            <small>🧠 他想记住的习惯（需你确认）：</small>
            {pendingRules.map((e) => (
              <HabitChip key={e.id} ownerId={p.id} e={e} />
            ))}
          </section>
        )}
        <AffairBoardSelection key={selection.surfaceId} selection={selection}>
          {section('等你定', waiting, '现在没有卡住等你的事。', 'wait')}
          {section('进行中', open, '没有进行中的事。', 'open')}
          {!!delivered.length && section('最近交付', delivered, '', 'done')}
        </AffairBoardSelection>
      </div>
      <div className="own-people-bottom">
        <div className="own-people-tabs" role="tablist" aria-label="记忆与描述">
          {(
            [
              ['memory', '记忆'],
              ...(LEVELS_VISIBLE ? ([['audit', '代批与放行']] as Array<[BoardTab, string]>) : []),
              ['description', '描述'],
            ] as Array<[BoardTab, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              className={tab === k ? 'active' : ''}
              onClick={() => setTab(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="own-people-pane">
          {tab === 'audit' && <LevelPane p={p} setError={setError} />}
          {tab === 'memory' && <MemoryList ownerId={p.id} />}
          {tab === 'description' && (
            <>
              <div className="own-people-desc-bar">
                <small>描述.md 由你维护，可以直接在访达里改；Bot 只能提议修改。</small>
                <button
                  onClick={() =>
                    void window.cclinkStudio.ownerProfiles
                      .reveal(p.id)
                      .catch((e) => setError(String(e)))
                  }
                >
                  在访达中显示
                </button>
              </div>
              <pre className="own-people-desc">{description ?? '读取中…'}</pre>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** A habit the employee wants to remember, answered in place: remember it or drop it. */
export function HabitChip({ ownerId, e }: { ownerId: string; e: MemoryEntry }) {
  const { confirm, remove } = useOwnerMemory.getState()
  const [error, setError] = useState('')
  const act = (fn: () => Promise<unknown>) =>
    void fn().catch((err) => setError(err instanceof Error ? err.message : String(err)))
  return (
    <span
      className="own-habit"
      data-memory-card={e.id}
      title={
        (e.trust === 'external' ? '来自外部资料，请核对 · ' : '') +
        '来源：' +
        (e.source.note || '对话')
      }
    >
      {e.trust === 'external' && '⚠ '}
      {e.text}
      <button aria-label={'记住：' + e.text} onClick={() => act(() => confirm(ownerId, e.id))}>
        记住
      </button>
      <button aria-label={'不记：' + e.text} onClick={() => act(() => remove(ownerId, e.id))}>
        ×
      </button>
      {error && <small role="alert">{error}</small>}
    </span>
  )
}

/** Closes the new-Owner Tab and opens the created Owner's board. */
export function finishNewOwner(tabId: string, ownerId: string): void {
  openOwnerBoard(ownerId)
  useTabStore.getState().closeTab(tabId)
}

/**
 * The responsibility bar on top of an affair Tab: who is responsible, pause or resume, and
 * reassign. Pausing stops new work and the runs in flight (ADR 0039).
 */
export function AffairOwnerBar({ a }: { a: Affair }) {
  const profiles = useOwnerProfiles((s) => s.items)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const memory = useOwnerMemory((s) => (a.ownerId ? s.entries[a.ownerId] : undefined))
  useEffect(() => {
    if (a.ownerId) void useOwnerMemory.getState().load(a.ownerId)
  }, [a.ownerId])
  const fromHere = pendingMemory(memory).filter((e) => e.source.affairId === a.id)
  if (!a.ownerId || !a.directory) return null
  const owner = profiles.find((p) => p.id === a.ownerId)
  const others = profiles.filter(
    (p) =>
      p.status === 'active' && p.id !== a.ownerId && sameHome(a.workspaceHome, p.workspaceHome),
  )
  const disabled = owner?.status === 'disabled'
  const done = a.research?.phase === 'done'
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    void fn()
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }
  return (
    <div
      className={'own-owner-bar' + (a.paused ? ' paused' : '')}
      role="group"
      aria-label="负责人"
      data-affair-owner-bar={a.id}
    >
      {owner && <OwnerAvatar p={owner} />}
      <span>
        负责人 <b>{owner?.name ?? '未知 Bot'}</b>
        {disabled && ' · 已停用'}
      </span>
      {a.paused ? (
        <span className="own-owner-bar-state">
          ⏸ {a.paused.reason}。Bot 不会派新工作，正在跑的执行已停下。
        </span>
      ) : done ? (
        <span className="own-owner-bar-state">已交付</span>
      ) : (
        <span className="own-owner-bar-state">由 {owner?.name ?? 'Bot'} 推进</span>
      )}
      <span className="own-flex" />
      {a.paused && !disabled && (
        <button disabled={busy} onClick={() => run(() => resumeAffair(a))}>
          恢复 {owner?.name ?? 'Bot'}
        </button>
      )}
      {!a.paused && !done && (
        <button disabled={busy} onClick={() => run(() => pauseAffair(a, PAUSED_BY_USER))}>
          暂停
        </button>
      )}
      {!!others.length && (
        <select
          aria-label="改派给"
          value=""
          disabled={busy}
          onChange={(e) => {
            const target = others.find((p) => p.id === e.target.value)
            if (!target) return
            const higher =
              LEVELS_VISIBLE &&
              OWNER_LEVELS.indexOf(target.level) < OWNER_LEVELS.indexOf(owner?.level ?? 'ask')
            const consequence = higher
              ? `改派给${target.name}，以后按“${OWNER_LEVEL_LABELS[target.level]}”运行（第二刀启用）？`
              : `改派给${target.name}？`
            if (
              !window.confirm(
                consequence +
                  '\n记录和产物都保留；正在跑的执行先停下；新 Bot 不会拿到原 Bot 的私人记忆。',
              )
            )
              return
            run(() => reassignAffair(a, target.id))
          }}
        >
          <option value="">改派给…</option>
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {error && (
        <small role="alert" className="own-owner-bar-error">
          {error}
        </small>
      )}
      {fromHere.map((e) => (
        <MemoryCard key={e.id} ownerId={a.ownerId!} e={e} />
      ))}
    </div>
  )
}

/** A memory waiting for the user: remember as is, reword, or drop (ADR 0040 §3). */
export function MemoryCard({ ownerId, e }: { ownerId: string; e: MemoryEntry }) {
  const { confirm, remove } = useOwnerMemory.getState()
  const [error, setError] = useState('')
  const act = (fn: () => Promise<unknown>) =>
    void fn().catch((err) => setError(err instanceof Error ? err.message : String(err)))
  return (
    <div className="own-memory-card" data-memory-card={e.id}>
      <small>
        ◆ 记住这条{e.kind === 'rule' ? '规则' : '事实'}？
        {e.kind === 'rule' ? '会改变以后的做法' : ''}
        {e.trust === 'external' ? ' · 来自外部资料，请核对' : ''}
      </small>
      <b>“{e.text}”</b>
      <small>
        {e.id} · 来源：{e.source.note || '对话'}
      </small>
      <div className="own-memory-actions">
        <button className="own-primary" onClick={() => act(() => confirm(ownerId, e.id))}>
          记住
        </button>
        <button
          onClick={() => {
            const text = window.prompt('改成：', e.text)
            if (text && text.trim()) act(() => confirm(ownerId, e.id, text))
          }}
        >
          改一下
        </button>
        <button onClick={() => act(() => remove(ownerId, e.id))}>不记</button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

/** The board's 记忆 tab: pending first, then what the Owner remembers, each removable. */
function MemoryList({ ownerId }: { ownerId: string }) {
  const entries = useOwnerMemory((s) => s.entries[ownerId])
  const error = useOwnerMemory((s) => s.error)
  const remove = useOwnerMemory((s) => s.remove)
  if (!entries) return <small className="own-side-note">读取中…</small>
  const active = entries.filter((e) => e.status === 'active')
  return (
    <div className="own-memory-list">
      {error && <small role="alert">{error}</small>}
      {pendingMemory(entries).map((e) => (
        <MemoryCard key={e.id} ownerId={ownerId} e={e} />
      ))}
      {!active.length && !pendingMemory(entries).length && (
        <small className="own-side-note">
          还没有记忆。你在对话里说“以后都…”这类要求时，Bot 会提议记住，规则要你确认。
        </small>
      )}
      {active.map((e) => (
        <div key={e.id} className="own-memory-row" data-memory={e.id}>
          <span className={'own-tag ' + (e.kind === 'rule' ? 'own-tag-role' : '')}>
            {e.kind === 'rule' ? '规则' : '事实'}
          </span>
          <span>{e.text}</span>
          <small>
            {e.id} v{e.version} · {e.source.note}
          </small>
          <button
            onClick={() =>
              void remove(ownerId, e.id).catch((cause) =>
                useOwnerMemory.setState({ error: '撤销记忆失败：' + String(cause) }),
              )
            }
          >
            撤销
          </button>
        </div>
      ))}
    </div>
  )
}

/**
 * 代批与放行: the Owner's permission level, which only you change (ADR 0041). Slice 1 stores it;
 * it takes effect in slice 2, and the records of automatic approvals appear here then.
 */
function LevelPane({ p, setError }: { p: OwnerProfile; setError: (e: string) => void }) {
  const update = useOwnerProfiles((s) => s.update)
  const setLevel = (level: OwnerLevel) =>
    void update(p.id, {
      name: p.name,
      avatar: p.avatar,
      roleRef: p.roleRef,
      duty: p.duty,
      level,
    }).catch((e) => setError(String(e)))
  return (
    <div className="own-level-pane">
      <div className="own-people-desc-bar">
        <span>
          权限级别 <span className="own-tag">第二刀启用</span>
        </span>
        <select
          aria-label="权限级别"
          value={p.level}
          onChange={(e) => setLevel(e.target.value as OwnerLevel)}
        >
          {OWNER_LEVELS.map((l) => (
            <option key={l} value={l}>
              {OWNER_LEVEL_LABELS[l]}
            </option>
          ))}
        </select>
        <button disabled={p.level === 'ask'} onClick={() => setLevel('ask')}>
          一键降到逐项确认
        </button>
      </div>
      <small className="own-side-note">
        {LEVEL_NOTES[p.level]} 在第二刀启用前，Bot
        的会话仍按现有权限规则运行；代批和自动放行的记录届时出现在这里。
      </small>
    </div>
  )
}
