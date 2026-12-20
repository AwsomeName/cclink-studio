import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  ownerDeskConversation,
  OWNER_LEVEL_LABELS,
  OWNER_LEVELS,
  type OwnerLevel,
  type OwnerProfile,
} from '@shared/owner/profile'
import type { OwnerSandboxStatus } from '@shared/ipc/owner-profile'
import { agentRoleRefsEqual } from '@shared/agent-role'
import { useAgentRoles } from '../agent-profiles/use-agent-profiles'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { useOwners } from './owner-store'
import { useOwnerPrefs, currentWorker } from './owner-status'
import { BotRuntimeBadge, OwnerBoard, OwnerAvatar, ProfileEditor } from './owner-people'
import { OwnerMemorySettings } from './owner-memory-settings'
import { DeleteOwner } from './owner-deletion'
import { OwnerDescriptionEditor } from './owner-description-editor'
import { OwnerDeskContext } from './owner-desk-context'
import { OwnerLifecycleActions } from './owner-lifecycle-actions'
import {
  openOwnerHome,
  newAffairFor,
  openOwnerBoard,
  openOwnerDesk,
  openOwnerSettings,
  type BotSettingsGroup,
} from './owner-workbench'
import { homeLabel } from './affair-home'
import { LEVEL_NOTES } from './new-bot-options'
import { OwnerOverrideSettings } from './owner-override-settings'
import { activeWork, subscribeWork } from './research-work'
import { CopyOwnerDiagnostics } from './owner-diagnostics-button'
import { session } from './owner-agent'
import type { AgentRoleSummary } from '@shared/agent-role'

import type { Tab } from '../../types'
import { useSettingsStore } from '../../stores/settings-store'
import { slotTitle } from './owner-slots'
import { useBotEdits, setBotEdit, useBotSaveState, saveBotSettings } from './bot-setting-drafts'
import { useProfileLocationStatus } from './home-locations'

const GROUPS: Record<BotSettingsGroup, string> = {
  identity: '身份与职责',
  permissions: '权限',
  memory: '记忆',
  runtime: '运行方式',
  affair: '交办默认',
  notifications: '提醒',
}
const sandboxLabels: Record<OwnerSandboxStatus, string> = {
  available: '本机 macOS 单层 sandbox-exec 启动成功。每轮命令仍须单独核验隔离范围。',
  unavailable: '本机 macOS 单层 sandbox-exec 未能启动。运行时会按本轮核验结果限制命令。',
  'non-macos': '当前系统不适用 macOS 单层 sandbox-exec。命令按当前运行时的沙箱和确认策略执行。',
}

function GlobalLink() {
  return <button onClick={() => openOwnerHome('settings')}>Bot 全局默认 ↗</button>
}

function Identity({
  p,
  role,
  locationStatus,
}: {
  p: OwnerProfile
  role?: AgentRoleSummary
  locationStatus: ReturnType<typeof useProfileLocationStatus>
}) {
  const saving = useBotSaveState((s) => s[p.id]?.busy)
  const draft = useBotEdits((s) => s[p.id]?.identity)
  const [open, setOpen] = useState(false)
  const editing = open || !!draft
  const setEditing = (start: boolean) => {
    setOpen(start)
    if (!start) setBotEdit(p.id, 'identity', undefined)
  }
  const { locations, error, retry } = locationStatus
  const location = locations[p.id]
  return (
    <>
      <div className="own-settings-row">
        <OwnerAvatar p={p} size={32} />
        <b>{p.name}</b>
        <span>{p.duty}</span>
        <button disabled={saving} onClick={() => setEditing(!editing)}>
          {editing ? '取消编辑' : '编辑资料'}
        </button>
      </div>
      {editing && <ProfileEditor p={p} done={() => setEditing(false)} />}
      <p>
        类型 {p.roleRef ? (role?.label ?? p.roleRef.roleId) + ' · v' + p.roleRef.version : '未绑定'}
      </p>
      {role && (
        <details>
          <summary>模板 SOUL.md 摘要</summary>
          <p>{role.soul?.markdown.slice(0, 1200) || role.description}</p>
        </details>
      )}
      <p className={location?.status === 'missing' ? 'own-missing-project' : undefined}>
        所在项目 · {homeLabel(p.workspaceHome)} ·{' '}
        {location
          ? {
              here: location.path ? '已核验' : '当前没有本机路径',
              moved: '已定位新路径',
              missing: '目录缺失',
              remote_unsupported: '远程项目暂不支持',
            }[location.status]
          : '尚未核验'}
      </p>
      {(location?.status === 'missing' || error) && <button onClick={retry}>重新定位目录</button>}
      <code>
        {location?.path ?? (p.workspaceHome.kind === 'local' ? p.workspaceHome.path : '')}
      </code>
      {error && <small role="alert">{error}</small>}
      <p>类型 ≠ 实例。此 Bot 永久绑定本项目。其他项目可用同一类型新建独立 Bot。</p>
    </>
  )
}

function SandboxStatus({ full }: { full: boolean }) {
  const [sandbox, setSandbox] = useState('')
  useEffect(() => {
    if (full) return
    let live = true
    void window.cclinkStudio.ownerProfiles
      .sandboxStatus()
      .then((status) => live && setSandbox(sandboxLabels[status]))
      .catch((e) => live && setSandbox('探测失败：' + String(e)))
    return () => {
      live = false
    }
  }, [full])
  return (
    <p data-owner-sandbox>
      系统命令沙箱 ·{' '}
      {full ? '完全访问的命令使用登录 shell，不进入系统沙箱。' : sandbox || '正在探测…'}
    </p>
  )
}

function Permissions({ p, full, unknown }: { p: OwnerProfile; full: boolean; unknown: boolean }) {
  const saving = useBotSaveState((s) => s[p.id]?.busy)
  async function change(level: OwnerLevel) {
    if (full || unknown || saving || p.level === level) return
    if (
      OWNER_LEVELS.indexOf(level) < OWNER_LEVELS.indexOf(p.level) &&
      !window.confirm(
        '将「' +
          p.name +
          '」从' +
          OWNER_LEVEL_LABELS[p.level] +
          '改为' +
          OWNER_LEVEL_LABELS[level] +
          '？\n' +
          LEVEL_NOTES[level],
      )
    )
      return
    const { name, avatar, duty, roleRef } = p
    await saveBotSettings(p.id, async () => {
      await useOwnerProfiles.getState().update(p.id, { name, avatar, duty, roleRef, level })
    })
  }
  return (
    <>
      <div
        role="status"
        className={full || unknown || p.level === 'full' ? 'bot-policy warning' : 'bot-policy'}
      >
        {unknown ? (
          '尚未核实 Studio 权限，暂不能修改。'
        ) : full ? (
          <>
            <b>当前生效 · Studio 全局完全访问</b>
            <p>
              已保存的「{OWNER_LEVEL_LABELS[p.level]}
              」和外来内容确认暂不生效。允许读写项目外文件、删除和联网，也会覆盖参考文件和追加联网确认。请在聊天输入框的权限菜单切回，空闲后恢复原设置。
            </p>
          </>
        ) : (
          <>
            <b>当前策略 · {OWNER_LEVEL_LABELS[p.level]}</b>
            <p>{LEVEL_NOTES[p.level]}</p>
          </>
        )}
      </div>
      {unknown && (
        <button onClick={() => void useSettingsStore.getState().loadSettings()}>
          重新读取 Studio 权限
        </button>
      )}
      <fieldset className="own-people-levels" disabled={saving || full || unknown}>
        <legend>权限级别</legend>
        {OWNER_LEVELS.map((level) => (
          <label key={level} className={p.level === level ? 'chosen' : ''}>
            <input
              name={'level-' + p.id}
              type="radio"
              aria-label={OWNER_LEVEL_LABELS[level]}
              checked={p.level === level}
              onChange={() => void change(level)}
            />
            <b>{OWNER_LEVEL_LABELS[level]}</b>
            <small>{LEVEL_NOTES[level]}</small>
          </label>
        ))}
      </fieldset>
      <button
        disabled={saving || full || unknown || p.level === 'ask'}
        onClick={() => void change('ask')}
      >
        一键降到逐项确认
      </button>
      <p className="own-security-floor">
        付款、验证码、签名、账号权限与未经授权的对外提交仍受保护。完全访问下的命令能修改和删除项目外文件。
      </p>
      <OwnerOverrideSettings p={p} group="security" locked={full || unknown} />
    </>
  )
}

function Audit({ p }: { p: OwnerProfile }) {
  const affairs = useOwners((s) => s.items).filter((a) => a.ownerId === p.id)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const selected = affairs.find((a) => a.id === filter)
  const workerLoading = useAgentStore(
    (s) => selected && s.conversations[session(selected, currentWorker(selected))]?.loading,
  )
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const lines = (filter ? affairs.filter((a) => a.id === filter) : affairs).flatMap((a) =>
    (a.directory?.autoApprovals ?? [])
      .filter((line) => line.startsWith('owner:' + p.id + ' ·'))
      .map((line) => a.title + ' · ' + line),
  )
  return (
    <>
      <div className="own-settings-row">
        <label>
          交办{' '}
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部交办</option>
            {affairs.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <CopyOwnerDiagnostics
            a={selected}
            active={active.has(selected.id)}
            workerLoading={!!workerLoading}
          />
        )}
        <button
          onClick={() =>
            void window.cclinkStudio.ownerProfiles.reveal(p.id).catch((e) => setError(String(e)))
          }
        >
          打开本地资料目录
        </button>
      </div>
      {lines.length ? lines.map((line, i) => <p key={i}>{line}</p>) : <p>暂无自动放行记录</p>}
      {error && <p role="alert">{error}</p>}
    </>
  )
}

export function BotHomePage({
  ownerId,
  view,
  group,
}: {
  ownerId: string
  view: NonNullable<Tab['ownerAffair']>['view']
  group?: BotSettingsGroup
}) {
  const saveState = useBotSaveState((s) => s[ownerId])
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scroll.current?.scrollTo(0, 0)
  }, [ownerId, view, group])
  const p = useOwnerProfiles((s) => s.items.find((item) => item.id === ownerId))
  const profileError = useOwnerProfiles((s) => s.error)
  const loaded = useOwnerProfiles((s) => s.loaded)
  const prefsError = useOwnerPrefs((s) => s.error)
  const prefs = useOwnerPrefs((s) => s.prefs)
  const memory = useOwnerMemory((s) => s.entries[ownerId])
  const full = useAgentStore((s) => s.permissionMode === 'full')
  const unknown = useSettingsStore((s) => s.loading || !!s.error)
  const runtime = useAgentStore(
    (s) => s.conversations[ownerDeskConversation(ownerId)]?.runtimeBinding?.kind,
  )
  const locationStatus = useProfileLocationStatus()
  const location = locationStatus.locations[ownerId]
  const { roles } = useAgentRoles()
  useEffect(() => {
    void useOwnerMemory.getState().load(ownerId)
    void useOwnerPrefs.getState().load()
  }, [ownerId])
  useEffect(() => {
    if (!p) return
    const { tabs, updateTabTitle } = useTabStore.getState()
    for (const tab of tabs)
      if (tab.ownerAffair?.ownerId === ownerId && tab.title !== p.name)
        updateTabTitle(tab.id, p.name)
  }, [ownerId, p])

  if (!p) return <p>{profileError || (loaded ? '这个 Bot 已不存在。' : '读取中…')}</p>
  const selectedRole = roles.find((r) => agentRoleRefsEqual(r, p.roleRef))
  const role = p.roleRef
    ? (selectedRole?.label ?? p.roleRef.roleId) + ' · v' + p.roleRef.version
    : '未绑定角色'
  const active = group && Object.hasOwn(GROUPS, group) ? group : 'identity'
  const limit = p.affairOverride?.webLimit ?? (prefsError ? undefined : prefs?.webLimit)
  const unavailable = (
    <p role="status">
      {prefsError || '正在读取全局默认…'}{' '}
      {prefsError && <button onClick={() => void useOwnerPrefs.getState().load()}>重试</button>}
    </p>
  )
  const currentRuntime =
    runtime === 'codex'
      ? 'Codex'
      : runtime === 'claude-code'
        ? 'Claude Code'
        : (runtime ?? '未打开')
  const settings = (key: BotSettingsGroup) => openOwnerSettings(ownerId, key)
  const section = (label: string, children: ReactNode) => (
    <section aria-label={label}>
      <h2>{label}</h2>
      {children}
    </section>
  )
  const missing = location?.status === 'missing' || location?.status === 'remote_unsupported'
  const count =
    Object.keys(p.runtimeOverride ?? {}).length +
    Object.keys(p.affairOverride ?? {}).length +
    Number(p.doNotDisturb !== undefined) +
    Number(p.confirmAfterExternalRead !== undefined)
  return (
    <section
      className="owner-dialog owner-host-tab bot-page own-instance-layout"
      aria-label="Bot 主页"
      data-bot-home={p.id}
      data-owner-board={!view ? p.id : undefined}
    >
      <div ref={scroll} className="own-people-top">
        <header className="own-people-head">
          <OwnerAvatar p={p} size={46} />
          <div className="own-people-title">
            <h1>
              {p.name}
              <BotRuntimeBadge profile={p} />
              <small>{role}</small>
            </h1>
            <div className="own-people-meta">
              {p.duty || <button onClick={() => settings('identity')}>补充一句职责</button>}
            </div>
          </div>
          <div className="own-people-head-actions">
            <button onClick={() => void openOwnerDesk(p.id)} disabled={missing}>
              聊天
            </button>
            <button
              className="own-primary"
              aria-label={'给' + p.name + '派活'}
              disabled={p.status !== 'active' || missing}
              onClick={() => newAffairFor(p.id)}
            >
              ＋ 派活
            </button>
          </div>
        </header>
        <div className="own-board-summary" aria-label="Bot 设置摘要">
          <button onClick={() => settings('identity')} title={location?.path}>
            {homeLabel(p.workspaceHome)} ·{' '}
            {missing ? '项目不可用' : location?.path ? '已核验' : '尚未核验'}
          </button>
          <button onClick={() => settings('permissions')} className={full ? 'bot-warning' : ''}>
            {unknown ? '权限待核实' : full ? '全局完全访问' : OWNER_LEVEL_LABELS[p.level]}
          </button>
          <button onClick={() => settings('memory')}>
            记忆 {memory?.filter((e) => e.status === 'active').length ?? '—'}
          </button>
          <button onClick={() => settings('runtime')}>主聊天 · {currentRuntime}</button>
          <button onClick={() => settings('affair')}>新交办 · 联网 {limit ?? '—'} 次</button>
          {p.doNotDisturb && <button onClick={() => settings('notifications')}>免打扰</button>}
        </div>
        <nav className="bot-page-nav" aria-label="Bot 主页分区">
          <button aria-pressed={!view} onClick={() => openOwnerBoard(ownerId)}>
            工作看板
          </button>
          <button aria-pressed={view === 'settings'} onClick={() => settings('identity')}>
            设置
          </button>
          <button
            aria-pressed={view === 'manage'}
            onClick={() => openOwnerBoard(ownerId, 'manage')}
          >
            管理
          </button>
          <span className="own-flex" />
          {!!count && <small>已覆写 {count} 项</small>}
        </nav>
        {missing && (
          <p role="alert">
            项目目录不可用，无法在本机执行。
            <button onClick={() => settings('identity')}>检查项目</button>
          </p>
        )}
        {saveState?.busy && <small role="status">正在保存 Bot 设置…</small>}
        {saveState?.error && (
          <p role="alert">
            设置未保存 · {saveState.error}
            <button onClick={() => useBotSaveState.setState({ [ownerId]: { busy: false } })}>
              知道了
            </button>
          </p>
        )}
        {p.status !== 'active' && view !== 'manage' && (
          <p className="bot-policy warning">
            已停用，不能接收新交办。
            <button onClick={() => openOwnerBoard(ownerId, 'manage')}>管理启停</button>
          </p>
        )}
        {!view ? (
          <OwnerBoard p={p} />
        ) : (
          <div className="own-instance-body" data-owner-settings={ownerId}>
            {view === 'manage' ? (
              <>
                {section(
                  '交办与启停',
                  <div className="own-settings-row">
                    <OwnerLifecycleActions p={p} />
                  </div>,
                )}
                {section(
                  '诊断与审计',
                  <>
                    {unknown ? (
                      <p>权限待核实</p>
                    ) : (
                      <SandboxStatus full={full || p.level === 'full'} />
                    )}
                    <Audit p={p} />
                  </>,
                )}
                {section(
                  '删除与恢复',
                  <>
                    <p>删除前需处理未完成交办。主聊天只读归档，30 天内可从项目 Bot 列表恢复。</p>
                    <DeleteOwner p={p} />
                  </>,
                )}
              </>
            ) : (
              <>
                <nav className="bot-subnav" aria-label="Bot 设置分组">
                  {(Object.keys(GROUPS) as BotSettingsGroup[]).map((key) => (
                    <button key={key} aria-pressed={active === key} onClick={() => settings(key)}>
                      {GROUPS[key]}
                    </button>
                  ))}
                </nav>
                {active === 'identity' && (
                  <>
                    {section(
                      '身份与职责',
                      <Identity p={p} role={selectedRole} locationStatus={locationStatus} />,
                    )}
                    {section(
                      '工作说明',
                      <>
                        <p>写下方法和交付格式，供后续工作使用。编辑说明不会授予权限。</p>
                        <OwnerDescriptionEditor ownerId={ownerId} visible />
                      </>,
                    )}
                  </>
                )}
                {active === 'permissions' &&
                  section('权限与安全', <Permissions p={p} full={full} unknown={unknown} />)}
                {active === 'memory' && section('记忆', <OwnerMemorySettings ownerId={ownerId} />)}
                {active === 'runtime' &&
                  section(
                    '运行方式',
                    <>
                      <div className="bot-policy">
                        主聊天 · {currentRuntime}{' '}
                        {prefs && !prefsError && (
                          <>　下次新开 · {slotTitle(p.runtimeOverride?.desk ?? prefs.deskSlot)}</>
                        )}
                      </div>
                      <div className="own-settings-row">
                        <OwnerDeskContext ownerId={ownerId} />
                      </div>
                      <p>
                        运行时更改只用于新会话。单件交办指定后固定使用指定项。agy 仅支持纯文本交办。
                      </p>
                      {prefs && !prefsError ? (
                        <OwnerOverrideSettings p={p} group="runtime" prefs={prefs} />
                      ) : (
                        unavailable
                      )}
                    </>,
                  )}
                {active === 'affair' &&
                  section(
                    '新调研的方案草稿',
                    <>
                      <p>
                        只预填新交办，不修改已有方案。目录建议不授予权限。联网搜索和读取各计 1
                        次，上限为 1–200 次。
                      </p>
                      {prefs && !prefsError ? (
                        <OwnerOverrideSettings p={p} group="affair" prefs={prefs} />
                      ) : (
                        unavailable
                      )}
                    </>,
                  )}
                {active === 'notifications' &&
                  section(
                    '通知与提醒',
                    <>
                      <OwnerOverrideSettings p={p} group="notifications" />
                      {prefs && !prefsError ? (
                        <p>
                          全局顶栏计数 · {prefs.reminders.topbarCount ? '面板收起时显示' : '关闭'}
                        </p>
                      ) : (
                        unavailable
                      )}
                    </>,
                  )}
                <div className="own-settings-row">
                  <small>此页仅影响 {p.name}</small>
                  <span className="own-flex" />
                  <GlobalLink />
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
