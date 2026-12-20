import { setBotEdit, useBotEdits, useBotSaveState, saveBotSettings } from './bot-setting-drafts'
import { LEVEL_NOTES } from './new-bot-options'
import { OwnerRoleSelect } from './owner-role-select'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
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
import type { AgentRoleSummary } from '@shared/agent-role'
import { useOwners } from './owner-store'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import type { MemoryEntry } from '@shared/owner/memory'
import { useAffairPresentations } from './use-affair-presentations'
import { useBotRuntimeState } from './owner-signals'
import { AffairCard } from './owner-affair-card'
import { openOwnerDesk, openOwnerBoard, openOwnerHome } from './owner-workbench'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { ownerDeskConversation } from '@shared/owner/profile'
import type { Affair } from './affair'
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
export function NewOwnerForm({
  done,
  level = 'full',
}: {
  done: (id: string) => void
  level?: OwnerLevel
}) {
  const create = useOwnerProfiles((s) => s.create)
  const [name, setName] = useState('')
  const [glyph, setGlyph] = useState('')
  const [color, setColor] = useState<(typeof OWNER_COLORS)[number]>('blue')
  const [roles, setRoles] = useState<AgentRoleSummary[]>([])
  const [role, setRole] = useState('')
  const [duty, setDuty] = useState('')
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
      const target = captureActiveWorkspaceTarget()
      if (target.ref.kind !== 'local') throw new Error('请先打开本机项目。')
      const chosen = roles.find((r) => r.roleId === role)
      const p = await create({
        name: name.trim(),
        avatar: { glyph: shownGlyph, color },
        roleRef: chosen ? { roleId: chosen.roleId, version: chosen.version } : null,
        duty: duty.trim(),
        level,
      })
      if (isWorkspaceTargetCurrent(target)) done(p.id)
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
                  onChange={() => openOwnerHome('new-owner', l)}
                />
                <b>
                  {OWNER_LEVEL_LABELS[l]}
                  {l === 'full' ? ' · 默认' : ''}
                </b>
                <small>{LEVEL_NOTES[l]}</small>
              </label>
            ))}
            <small className="own-people-floor">
              完全访问下命令可读写和删除项目外文件。付款、验证码、账号权限与未经授权的对外提交仍受保护。
            </small>
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="own-people-actions">
          <button className="own-primary" disabled={!name.trim() || saving} onClick={submit}>
            {saving ? '正在创建…' : '创建并打开主页'}
          </button>
        </div>
      </main>
    </div>
  )
}

/** Name, avatar and duty of an existing Bot; 新建 gives generated ones (bot-create.ts). */
export function ProfileEditor({ p, done }: { p: OwnerProfile; done: () => void }) {
  const update = useOwnerProfiles((s) => s.update)
  const { name, avatar, roleRef, duty } = useBotEdits((s) => s[p.id]?.identity) ?? p
  const { glyph, color } = avatar
  const patch = (change: Partial<Pick<OwnerProfile, 'name' | 'avatar' | 'duty' | 'roleRef'>>) =>
    setBotEdit(p.id, 'identity', { name, avatar, roleRef, duty, ...change })
  const setName = (name: string) => patch({ name })
  const setGlyph = (glyph: string) => patch({ avatar: { glyph, color } })
  const setColor = (color: typeof avatar.color) => patch({ avatar: { glyph, color } })
  const setRoleRef = (roleRef: OwnerProfile['roleRef']) => patch({ roleRef })
  const setDuty = (duty: string) => patch({ duty })
  const saving = useBotSaveState((s) => s[p.id]?.busy)
  const shownGlyph = glyph.trim() || name.trim().slice(0, 1) || '◉'
  async function save() {
    if (!name.trim() || saving) return
    await saveBotSettings(p.id, async () => {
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
    })
  }
  return (
    <section className="own-people-form own-profile-edit" aria-label="编辑资料" inert={saving}>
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

export function BotRuntimeBadge({
  profile,
  activityOnly,
}: {
  profile: OwnerProfile
  activityOnly?: boolean
}) {
  const runtime = useBotRuntimeState(profile)
  const state = activityOnly ? runtime.activity : runtime
  return (
    <span className="own-tag" data-bot-state={state.kind}>
      {state.label}
    </span>
  )
}

export function OwnerBoard({ p }: { p: OwnerProfile }) {
  const views = useAffairPresentations()
  const items = useOwners((s) => s.items)
  const [filter, setFilter] = useState('all')
  const byUpdate = items.filter((a) => a.ownerId === p.id).sort((x, y) => y.updated - x.updated)
  const groups: Array<{ key: string; label: string; items: Affair[] }> = [
    {
      key: 'wait',
      label: '待处理',
      items: byUpdate.filter((a) => !a.closedAt && views[a.id].group === 'wait'),
    },
    {
      key: 'open',
      label: '进行中',
      items: byUpdate.filter((a) => !a.closedAt && views[a.id].group === 'active'),
    },
    {
      key: 'paused',
      label: '已暂停',
      items: byUpdate.filter((a) => !a.closedAt && views[a.id].group === 'paused'),
    },
    {
      key: 'done',
      label: '最近交付',
      items: byUpdate.filter((a) => views[a.id].lifecycle === 'done' && !a.closedAt),
    },
    { key: 'closed', label: '已关闭', items: byUpdate.filter((a) => a.closedAt) },
  ]
  const shown = groups.filter((g) => g.items.length)
  const active = shown.some((g) => g.key === filter) ? filter : 'all'
  const visible = shown.filter((g) => active === 'all' || g.key === active)
  const selection = useAffairSelection(
    visible.flatMap((g) => g.items),
    p.id,
  )
  const loaded = useOwners((s) => s.loaded)
  const error = useOwners((s) => s.error)
  return (
    <div>
      {error && <p role="alert">{error}</p>}
      {!byUpdate.length ? (
        <p className="own-side-note">
          {!loaded ? '正在读取交办…' : '还没有交办。可以先聊天，或点「派活」交给它一件调研。'}
        </p>
      ) : (
        <>
          <nav className="bot-subnav" aria-label="筛选交办">
            {[{ key: 'all', label: '全部' }, ...shown].map((g) => (
              <button key={g.key} aria-pressed={g.key === active} onClick={() => setFilter(g.key)}>
                {g.label}
              </button>
            ))}
            <span className="own-flex" />
            <small>共 {byUpdate.length} 件</small>
          </nav>
          <AffairBoardSelection key={selection.surfaceId} selection={selection}>
            {visible.map((g) => (
              <section
                className="own-people-sec"
                aria-label={g.label}
                data-board-section={g.key}
                key={g.key}
              >
                <h2>
                  {g.label} · {g.items.length}
                </h2>
                <div className="own-card-grid">
                  {g.items.map((a) => (
                    <AffairCard key={a.id} a={a} selection={selection} quiet={p.doNotDisturb} />
                  ))}
                </div>
              </section>
            ))}
          </AffairBoardSelection>
        </>
      )}
    </div>
  )
}

/** A habit the employee wants to remember, answered in place: remember it or drop it. */
export function HabitChip({ ownerId, e }: { ownerId: string; e: MemoryEntry }) {
  const { confirm, remove } = useOwnerMemory.getState()
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function act(fn: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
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
      {draft === null ? (
        <>
          {e.text}
          <button
            disabled={busy}
            aria-label={'记住：' + e.text}
            onClick={() => void act(() => confirm(ownerId, e.id))}
          >
            记住
          </button>
          <button
            disabled={busy}
            aria-label={'修改后记住：' + e.text}
            onClick={() => setDraft(e.text)}
          >
            改一下
          </button>
          <button
            disabled={busy}
            aria-label={'不记：' + e.text}
            onClick={() => void act(() => remove(ownerId, e.id))}
          >
            ×
          </button>
        </>
      ) : (
        <>
          <input
            autoFocus
            aria-label="修改记忆"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setDraft(null)
            }}
          />
          <button
            disabled={busy || !draft.trim()}
            onClick={() => void act(() => confirm(ownerId, e.id, draft.trim()))}
          >
            确认记住
          </button>
          <button disabled={busy} onClick={() => setDraft(null)}>
            取消
          </button>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </span>
  )
}

/** Closes the new-Owner Tab and opens the created Owner's board. */
export function finishNewOwner(tabId: string, ownerId: string): void {
  openOwnerBoard(ownerId)
  void openOwnerDesk(ownerId)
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
      {a.paused && !disabled && !presentation.deskRevision?.current && (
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
    </div>
  )
}

/** Proposed memories are decided only in the main chat. */
export function MemoryList({ ownerId }: { ownerId: string }) {
  const entries = useOwnerMemory((s) => s.entries[ownerId])
  const error = useOwnerMemory((s) => s.error)
  const remove = useOwnerMemory((s) => s.remove)
  if (!entries) return <small className="own-side-note">{error || '读取中…'}</small>
  const active = entries.filter((e) => e.status === 'active')
  return (
    <div className="own-memory-list">
      {error && <small role="alert">{error}</small>}
      {!!pendingMemory(entries).length && (
        <button onClick={() => void openOwnerDesk(ownerId)}>
          在主聊天查看 {pendingMemory(entries).length} 条记忆建议 →
        </button>
      )}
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
