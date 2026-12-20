import { useEffect, useMemo, useState } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { useToastStore } from '../../components/common/Toast'
import { useOwners } from './owner-store'
import { useAffairPresentations } from './use-affair-presentations'
import {
  affairTitle,
  newAffairFor,
  openOwnerBoard,
  openOwnerDesk,
  openOwnerHome,
} from './owner-workbench'
import { createBotNow } from './bot-create'
import { BotCreateError } from './bot-create-error'
import { deriveBotRuntimeState } from './owner-signals'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { OwnerAvatar } from './owner-people'
import { LEVEL_NOTES } from './new-bot-options'
import {
  ownerDeskConversation,
  OWNER_LEVELS,
  OWNER_LEVEL_LABELS,
  type OwnerLevel,
} from '@shared/owner/profile'
import { DeletedOwners } from './owner-deletion'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeForPath } from './affair-home'
import type { HomeLocation, WorkspaceHome } from '@shared/owner/affair'
import './owner.css'

const REMOTE_PROJECT_REASON = '远程项目暂不支持运行本地 Bot。Bot 需要本机项目目录作为工作目录。'
const NO_PROJECT_REASON = '请先打开项目，再创建 Bot。'

/** The verified project at click time is still the target if navigation races with creation. */
async function createAndOpen(
  home: WorkspaceHome,
  level: OwnerLevel,
  setError: (e: string) => void,
): Promise<void> {
  try {
    const target = captureActiveWorkspaceTarget()
    const profile = await createBotNow(home, level)
    if (!isWorkspaceTargetCurrent(target)) return
    openOwnerBoard(profile.id)
    useToastStore
      .getState()
      .show('已新建「' + profile.name + '」，可在主页的设置中编辑资料', 'info')
    await openOwnerDesk(profile.id)
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e))
  }
}

/**
 * 顶栏「新建 Bot」：与 Bot 列表的「＋ 新建 Bot」同一条路径，只建在当前本地项目（ADR 0048 §4 修订）。
 * 项目在点击时核验；不能建时抛出与列表一致的原因，由调用方提示并打开 Bot 列表。
 */
export async function createBotInActiveProject(level: OwnerLevel = 'full'): Promise<void> {
  const workspace = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspace.kind === 'remote') throw new Error(REMOTE_PROJECT_REASON)
  if (workspace.kind !== 'local') throw new Error(NO_PROJECT_REASON)
  const target = captureActiveWorkspaceTarget()
  const project = await window.cclinkStudio.workspaceState.resolveLocalWorkspace(workspace.path)
  if (!isWorkspaceTargetCurrent(target)) return
  if (!project.valid) throw new Error('项目目录不可用：' + (project.error || workspace.path))
  let failure = ''
  await createAndOpen(
    homeForPath(workspace.path, useFixedSpacesStore.getState().spaces),
    level,
    (e) => (failure = e),
  )
  if (failure) throw new Error(failure)
}

export function BotListPanel() {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const profiles = useOwnerProfiles((s) => s.items)
  const [creating, setCreating] = useState(false)
  const [level, setLevel] = useState<OwnerLevel>('full')
  const [error, setError] = useState('')
  const [check, setCheck] = useState<{
    locations: Record<string, HomeLocation>
    reason?: string
  }>()
  useEffect(() => {
    setError('')
    if (workspace.kind !== 'local') return
    let generation = 0
    const refresh = async () => {
      const request = ++generation
      try {
        const [project, locations] = await Promise.all([
          window.cclinkStudio.workspaceState.resolveLocalWorkspace(workspace.path),
          window.cclinkStudio.ownerProfiles.locateHomes(),
        ])
        if (request === generation)
          setCheck({
            locations,
            reason: project.valid
              ? undefined
              : '项目目录不可用：' + (project.error || workspace.path),
          })
      } catch (e) {
        if (request === generation)
          setCheck({ locations: {}, reason: '项目归属核验失败：' + String(e) })
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [workspace, profiles])
  const reason =
    workspace.kind === 'remote'
      ? REMOTE_PROJECT_REASON
      : workspace.kind === 'global'
        ? NO_PROJECT_REASON
        : !check
          ? '正在核验项目目录…'
          : check.reason
  const projectBots = useMemo(
    () =>
      profiles.filter(
        (p) =>
          check?.locations[p.id] &&
          homeMatches(p.workspaceHome, workspace, spaces, check.locations[p.id]),
      ),
    [check, profiles, workspace, spaces],
  )
  const views = useAffairPresentations()
  const affairs = useOwners((s) => s.items)
  useEffect(() => {
    void useOwnerProfiles.getState().load()
  }, [])
  const profileError = useOwnerProfiles((s) => s.error)
  const memory = useOwnerMemory((s) => s.entries)
  const currentConversation = useAgentStore((s) => s.activeConversationId)
  useEffect(() => {
    for (const p of projectBots) void useOwnerMemory.getState().load(p.id)
  }, [projectBots])
  const conversations = useAgentStore((s) => s.conversations)
  const rows = projectBots
    .map((p) => ({
      p,
      s: deriveBotRuntimeState(
        p,
        affairs,
        views,
        !!conversations[ownerDeskConversation(p.id)]?.loading,
        pendingMemory(memory[p.id]).length,
      ),
    }))
    .sort(
      (x, y) =>
        Number(x.p.status === 'disabled') - Number(y.p.status === 'disabled') ||
        y.s.red - x.s.red ||
        x.p.createdAt - y.p.createdAt,
    )
  return (
    <div className="owner-dialog own-contacts own-bot-list" aria-label="Bot 列表">
      {reason && (
        <p className="own-side-note" role="status">
          {reason}
        </p>
      )}
      <BotCreateError message={error} />
      {profileError && (
        <small className="own-side-note" role="alert">
          {profileError}
        </small>
      )}
      <div className="own-contact-list" role="list">
        {!reason && !rows.length && <small className="own-side-note">本项目还没有 Bot。</small>}
        {!reason &&
          rows.map(({ p, s }) => {
            const current = currentConversation === ownerDeskConversation(p.id)
            const preview =
              s.kind === 'waiting' && s.waiting ? s.label + '：' + affairTitle(s.waiting) : s.label
            return (
              <div
                key={p.id}
                role="listitem"
                className={
                  'own-contact' +
                  (current ? ' current' : '') +
                  (p.status === 'disabled' ? ' disabled' : '')
                }
                data-owner-contact={p.id}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.currentTarget === e.target && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    void openOwnerDesk(p.id)
                  }
                }}
                onClick={() => void openOwnerDesk(p.id)}
                title={p.duty || p.name}
              >
                <OwnerAvatar p={p} size={28} />
                <span className="own-contact-main">
                  <span className="own-contact-name">{p.name}</span>
                  <small className="own-contact-preview">{preview}</small>
                </span>
                {s.red > 0 ? (
                  <span className="own-tree-dot quiet" aria-label={s.red + ' 件待决'}></span>
                ) : p.status !== 'disabled' && s.gray ? (
                  <span className="own-contact-gray" aria-label="有消息，有空再看" />
                ) : null}
                <button
                  className="own-contact-board"
                  title={p.name + '的主页'}
                  aria-label={p.name + '的主页'}
                  onClick={(e) => {
                    e.stopPropagation()
                    openOwnerBoard(p.id)
                  }}
                >
                  主页
                </button>
              </div>
            )
          })}
        {!reason && (
          <DeletedOwners key={workspace.kind === 'local' ? workspace.path : ''} projectOnly />
        )}
        {!reason && rows.some(({ p }) => p.status === 'active') && (
          <button className="own-bot-list-new" onClick={() => newAffairFor(null)}>
            ＋ 交办一件事
          </button>
        )}
      </div>
      <div className="own-tree-foot">
        <div className="own-settings-row">
          <button
            type="button"
            className="own-flex"
            disabled={creating || !!reason || !!profileError}
            aria-label="新建 Bot"
            onClick={async () => {
              if (workspace.kind !== 'local') return
              setCreating(true)
              setError('')
              try {
                await createAndOpen(homeForPath(workspace.path, spaces), level, setError)
              } finally {
                setCreating(false)
              }
            }}
          >
            ＋ 新建 Bot · {OWNER_LEVEL_LABELS[level]}
          </button>
        </div>
        <details>
          <summary>新建选项</summary>
          <label>
            新建权限{' '}
            <select
              aria-label="新建 Bot 权限级别"
              value={level}
              onChange={(e) => setLevel(e.target.value as OwnerLevel)}
            >
              {OWNER_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {OWNER_LEVEL_LABELS[l]}
                </option>
              ))}
            </select>
          </label>
          <small className="own-side-note">{LEVEL_NOTES[level]}</small>
          <button
            disabled={!!reason || !!profileError}
            onClick={() => openOwnerHome('new-owner', level)}
          >
            填写资料后创建
          </button>
        </details>
        <button onClick={() => openOwnerHome('settings')}>Bot 全局默认 ↗</button>
      </div>
    </div>
  )
}
