import { LEVEL_NOTES } from './new-bot-options'
import { useAgentRoles } from '../agent-profiles/use-agent-profiles'
import { OwnerRoleSelect } from './owner-role-select'
import { OwnerLifecycleActions } from './owner-lifecycle-actions'
import { useDescriptionDrafts } from './owner-description-drafts'
import { AffairBoardSelection } from './affair-board-selection'
import { useAffairSelection } from './use-affair-selection'
import { sameHome } from '@shared/owner/affair'
import { useEffect, useState } from 'react'
import {
  OWNER_COLORS,
  OWNER_LEVEL_LABELS,
  OWNER_LEVELS,
  type OwnerLevel,
  type OwnerProfile,
} from '@shared/owner/profile'
import { agentRoleRefsEqual, type AgentRoleSummary } from '@shared/agent-role'
import { useOwners } from './owner-store'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import type { MemoryEntry } from '@shared/owner/memory'
import { useAffairPresentations } from './use-affair-presentations'
import { useBotRuntimeState } from './owner-signals'
import { AffairCard } from './owner-affair-card'
import { newAffairFor, openOwnerSettings, openOwnerBoard } from './owner-workbench'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { ownerDeskConversation } from '@shared/owner/profile'
import type { Affair } from './affair'
import { homeLabel } from './affair-home'
import { PAUSED_BY_USER, pauseAffair, reassignAffair, resumeAffair } from './owner-affair-actions'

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

const LEVELS_VISIBLE = true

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
            <legend>权限级别 · 只有你能改</legend>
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
              命令的路径检查不是 OS 级沙箱。 任何级别都会停下来问你：付款、验证码 / 扫码 /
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

/** Name, avatar and duty of an existing Bot; 新建 gives generated ones (bot-create.ts). */
export function ProfileEditor({ p, done }: { p: OwnerProfile; done: () => void }) {
  const update = useOwnerProfiles((s) => s.update)
  const [name, setName] = useState(p.name)
  const [glyph, setGlyph] = useState(p.avatar.glyph)
  const [color, setColor] = useState(p.avatar.color)
  const [roleRef, setRoleRef] = useState(p.roleRef)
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
        roleRef,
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
    <section className="own-people-form own-profile-edit" aria-label="编辑资料">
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
      <OwnerRoleSelect value={roleRef} onChange={setRoleRef} />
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

export function BotRuntimeBadge({ profile }: { profile: OwnerProfile }) {
  const state = useBotRuntimeState(profile)
  return (
    <span className="own-tag" data-bot-state={state.kind}>
      {state.label}
      {state.red ? ' · ' + state.red : ''}
    </span>
  )
}

/**
 * An employee's board (docs/design/owner-im-2026-12-04 §5): one card per affair, grouped by what
 * it needs, so its state, blocker, sources and files show without opening it. The settings summary links to the instance Tab. Affair facts are read from the affairs; nothing is copied here.
 */
export function OwnerBoard({ ownerId }: { ownerId: string }) {
  const { roles } = useAgentRoles()
  const views = useAffairPresentations()
  const profiles = useOwnerProfiles((s) => s.items)
  const loaded = useOwnerProfiles((s) => s.loaded)
  const p = profiles.find((x) => x.id === ownerId)
  const affairs = useOwners((s) => s.items).filter((a) => a.ownerId === ownerId)
  const description = useDescriptionDrafts((s) => s.byOwner[ownerId])
  const memory = useOwnerMemory((s) => s.entries[ownerId])

  useEffect(() => {
    void useDescriptionDrafts.getState().load(ownerId)
    void useOwnerMemory.getState().load(ownerId)
  }, [ownerId])
  const byUpdate = [...affairs].sort((x, y) => y.updated - x.updated)
  const waiting = byUpdate.filter((a) => views[a.id].blockedOnYou)
  const open = byUpdate.filter((a) => views[a.id].group === 'active')
  const paused = byUpdate.filter((a) => !views[a.id].blockedOnYou && views[a.id].group === 'paused')
  const delivered = byUpdate
    .filter((a) => !waiting.includes(a) && views[a.id].group === 'done')
    .slice(0, 6)
  const selection = useAffairSelection(
    p ? [...waiting, ...open, ...paused, ...delivered] : [],
    ownerId,
  )
  if (!p) return <p className="own-tab-empty">{loaded ? '这个 Bot 已不存在。' : '读取中…'}</p>
  const role = p.roleRef
    ? (roles.find((r) => agentRoleRefsEqual(r, p.roleRef))?.label ?? p.roleRef.roleId) +
      ' · v' +
      p.roleRef.version
    : null
  const section = (label: string, list: Affair[], empty: string, key: string) => (
    <section className="own-people-sec" aria-label={label} data-board-section={key}>
      <h2>
        {label} · {list.length}
      </h2>
      {list.length ? (
        <div className="own-card-grid">
          {list.map((a) => (
            <AffairCard key={a.id} a={a} selection={selection} quiet={p.doNotDisturb} />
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
              <BotRuntimeBadge profile={p} />
            </h1>
            <div className="own-people-meta">
              <span>{p.duty || '还没写职责'}</span>
              <span>· 所在项目：{homeLabel(p.workspaceHome)}</span>
            </div>
          </div>
          <div className="own-flex" />
          <div className="own-people-head-actions">
            <button
              className="own-primary"
              disabled={p.status !== 'active'}
              onClick={() => newAffairFor(p.id)}
            >
              ＋ 给{p.name}派活
            </button>
            <button
              aria-label={p.name + ' · 设置'}
              title="Bot 设置"
              onClick={() => openOwnerSettings(p.id)}
            >
              ⚙
            </button>
            <details className="own-desk-menu">
              <summary aria-label="看板更多操作">⋯</summary>
              <div>
                <OwnerLifecycleActions p={p} />
              </div>
            </details>
          </div>
        </header>
        <div className="own-board-summary" aria-label="Bot 设置摘要">
          <span>
            角色 {role ?? '未绑定'} · 权限 {OWNER_LEVEL_LABELS[p.level]} · 记忆{' '}
            {memory ? memory.filter((e) => e.status === 'active').length : '—'} · 描述{' '}
            {description?.error
              ? '读取失败'
              : description?.base
                ? description.base.content.trim()
                  ? '已填写'
                  : '未填写'
                : '读取中'}
          </span>
          <small>
            已覆写{' '}
            {Object.keys(p.runtimeOverride ?? {}).length +
              Object.keys(p.affairOverride ?? {}).length +
              Number(p.doNotDisturb !== undefined) +
              Number(p.confirmAfterExternalRead !== undefined)}{' '}
            项
          </small>
          <button onClick={() => openOwnerSettings(p.id)}>去设置 ›</button>
        </div>
        <AffairBoardSelection key={selection.surfaceId} selection={selection}>
          {section('等你定', waiting, '现在没有卡住等你的事。', 'wait')}
          {section('进行中', open, '没有进行中的事。', 'open')}
          {!!paused.length && section('已暂停', paused, '', 'paused')}
          {!!delivered.length && section('最近交付', delivered, '', 'done')}
        </AffairBoardSelection>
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
  const presentation = useAffairPresentations()[a.id]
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
      <span className="own-flex" />
      {a.paused && !disabled && (
        <button disabled={busy} onClick={() => run(() => resumeAffair(a))}>
          恢复 {owner?.name ?? 'Bot'}
        </button>
      )}
      {presentation.primaryAction.kind === 'pause' && (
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
              ? `改派给${target.name}，以后按“${OWNER_LEVEL_LABELS[target.level]}”运行？`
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

/** Instance memory: pending first, then what the Owner remembers, each removable. */
export function MemoryList({ ownerId }: { ownerId: string }) {
  const entries = useOwnerMemory((s) => s.entries[ownerId])
  const error = useOwnerMemory((s) => s.error)
  const remove = useOwnerMemory((s) => s.remove)
  if (!entries) return <small className="own-side-note">{error || '读取中…'}</small>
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
