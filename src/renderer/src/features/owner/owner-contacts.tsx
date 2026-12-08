import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { useToastStore } from '../../components/common/Toast'
import { useOwners } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import { groupOf, waitsForMe } from './owner-status'
import type { Affair } from './affair'
import {
  affairTitle,
  newAffairFor,
  openOwnerBoard,
  openOwnerDesk,
  openOwnerHome,
} from './owner-workbench'
import { createBotNow } from './bot-create'
import { BotCreateError } from './bot-create-error'
import { useBotGrayTotal, useBotRedTotal } from './owner-signals'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { OwnerAvatar } from './owner-people'
import { ownerDeskConversation, type OwnerProfile } from '@shared/owner/profile'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeForPath } from './affair-home'
import type { HomeLocation, WorkspaceHome } from '@shared/owner/affair'
import { PAUSED_BY_USER } from './owner-affair-actions'
import './owner.css'

/** Red: an affair blocked on the user. Gray: news to read when free (a memory to confirm). */
export function employeeSignals(
  p: Pick<OwnerProfile, 'id'>,
  affairs: Affair[],
  active: ReadonlySet<string>,
  pendingMemories: number,
): { red: number; gray: boolean; waiting?: Affair; working?: Affair } {
  const mine = affairs.filter((a) => a.ownerId === p.id && !a.paused)
  const blocked = mine.filter((a) => waitsForMe(a, active.has(a.id)))
  return {
    red: blocked.length,
    gray: pendingMemories > 0,
    waiting: blocked.sort((x, y) => y.updated - x.updated)[0],
    working: mine
      .filter((a) => groupOf(a, active.has(a.id)) === 'active')
      .sort((x, y) => y.updated - x.updated)[0],
  }
}

/** The verified project at click time is still the target if navigation races with creation. */
async function createAndOpen(home: WorkspaceHome, setError: (e: string) => void): Promise<void> {
  try {
    const profile = await createBotNow(home)
    useToastStore
      .getState()
      .show('已新建「' + profile.name + '」，在它的看板里可以改名字和头像', 'info')
    await openOwnerDesk(profile.id)
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e))
  }
}

export function BotListPanel() {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const profiles = useOwnerProfiles((s) => s.items)
  const [error, setError] = useState('')
  const [check, setCheck] = useState<{
    workspace: typeof workspace
    profiles: typeof profiles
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
            workspace,
            profiles,
            locations,
            reason: project.valid
              ? undefined
              : '项目目录不可用：' + (project.error || workspace.path),
          })
      } catch (e) {
        if (request === generation)
          setCheck({ workspace, profiles, locations: {}, reason: '项目归属核验失败：' + String(e) })
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [workspace, profiles])
  const verified = check?.workspace === workspace && check.profiles === profiles ? check : undefined
  const reason =
    workspace.kind === 'remote'
      ? '远程项目暂不支持运行本地 Bot。Bot 需要本机项目目录作为工作目录。'
      : workspace.kind === 'global'
        ? '请先打开项目，再创建 Bot。'
        : !verified
          ? '正在核验项目目录…'
          : verified.reason
  const projectBots = useMemo(
    () =>
      profiles.filter(
        (p) =>
          verified?.locations[p.id] &&
          homeMatches(p.workspaceHome, workspace, spaces, verified.locations[p.id]),
      ),
    [verified, profiles, workspace, spaces],
  )
  const active = useSyncExternalStore(subscribeWork, activeWork)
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
  const rows = projectBots
    .map((p) => ({ p, s: employeeSignals(p, affairs, active, pendingMemory(memory[p.id]).length) }))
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
            const paused = affairs.filter(
              (a) => a.ownerId === p.id && a.paused?.reason.startsWith(PAUSED_BY_USER),
            ).length
            const preview =
              p.status === 'disabled'
                ? '已停用'
                : s.waiting
                  ? '等你：' + affairTitle(s.waiting)
                  : s.working
                    ? '在做：' + affairTitle(s.working)
                    : paused
                      ? '你暂停了 ' + paused + ' 件 · 在看板里恢复'
                      : p.duty || '空闲'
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
                onClick={() => void openOwnerDesk(p.id)}
                title={p.duty || p.name}
              >
                <OwnerAvatar p={p} size={28} />
                <span className="own-contact-main">
                  <span className="own-contact-name">{p.name}</span>
                  <small className={'own-contact-preview' + (s.red ? ' urgent' : '')}>
                    {preview}
                  </small>
                </span>
                {p.status !== 'disabled' && s.red > 0 ? (
                  <span className="own-contact-red" aria-label={s.red + ' 件卡住，等你处理'}>
                    {s.red}
                  </span>
                ) : p.status !== 'disabled' && s.gray ? (
                  <span className="own-contact-gray" aria-label="有消息，有空再看" />
                ) : null}
                <button
                  className="own-contact-board"
                  title={'看' + p.name + '的看板'}
                  aria-label={'看' + p.name + '的看板'}
                  onClick={(e) => {
                    e.stopPropagation()
                    openOwnerBoard(p.id)
                  }}
                >
                  看板
                </button>
              </div>
            )
          })}
        {!reason && rows.some(({ p }) => p.status === 'active') && (
          <button className="own-bot-list-new" onClick={() => newAffairFor(null)}>
            ＋ 交办一件事
          </button>
        )}
      </div>
      <div className="own-tree-foot">
        <button
          type="button"
          disabled={!!reason || !!profileError}
          aria-label="新建 Bot"
          onClick={() => {
            if (workspace.kind === 'local')
              void createAndOpen(homeForPath(workspace.path, spaces), setError)
          }}
        >
          ＋ 新建 Bot
        </button>
        <button onClick={() => openOwnerHome('settings')}>⚙ Bot 设置</button>
      </div>
    </div>
  )
}

/**
 * Status bar: totals across all projects,
 * so nothing blocked on you is missed while the left column is folded away.
 */
export function EmployeeStatusItem({ open }: { open: () => void }) {
  const red = useBotRedTotal()
  const gray = useBotGrayTotal()
  const any = useOwnerProfiles((s) => s.items.some((p) => p.status === 'active'))
  if (!any && !red) return null
  return (
    <button
      type="button"
      className="status-bar-item status-bar-employees"
      onClick={open}
      title="打开 Bot 列表"
      data-employee-status={red + ':' + gray}
    >
      <span className={'status-bar-dot' + (red ? ' red' : '')} aria-hidden />
      <span>卡住等处理：{red}</span>
      <span className="status-bar-dot gray" aria-hidden />
      <span>有空再看：{gray}</span>
    </button>
  )
}
