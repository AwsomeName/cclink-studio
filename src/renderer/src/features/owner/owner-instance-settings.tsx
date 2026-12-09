import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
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
import { OwnerAvatar, ProfileEditor } from './owner-people'
import { OwnerMemorySettings } from './owner-memory-settings'
import { DeleteOwner } from './owner-deletion'
import { OwnerDescriptionEditor } from './owner-description-editor'
import { OwnerDeskContext } from './owner-desk-context'
import { OwnerLifecycleActions } from './owner-lifecycle-actions'
import { openOwnerHome } from './owner-workbench'
import { homeLabel } from './affair-home'
import { LEVEL_NOTES } from './new-bot-options'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'
import { RUNTIME_STATUS } from '../../components/settings/compute-slots/compute-slots-view'
import { ownerSlotId } from '@shared/ipc/owner-preferences'
import { slotTitle } from './owner-slots'
import { activeWork, subscribeWork } from './research-work'
import { CopyOwnerDiagnostics } from './owner-diagnostics-button'
import { session } from './owner-agent'
import type { HomeLocation } from '@shared/owner/affair'

const GROUPS = [
  '基本身份',
  '描述文件',
  '记忆',
  '权限与安全',
  '运行时与主聊天',
  '交办默认',
  '通知与提醒',
  '诊断与审计',
  '启停与删除',
] as const
const sandboxLabels: Record<OwnerSandboxStatus, string> = {
  available: '本机 macOS 单层 sandbox-exec 启动成功。每轮命令仍须单独核验隔离范围。',
  unavailable: '本机 macOS 单层 sandbox-exec 未能启动。运行时会按本轮核验结果限制命令。',
  'non-macos': '当前系统不适用 macOS 单层 sandbox-exec。命令按当前运行时的沙箱和确认策略执行。',
}

function GlobalLink() {
  return <button onClick={() => openOwnerHome('settings')}>Bot 全局默认 ↗</button>
}

function Identity({ p }: { p: OwnerProfile }) {
  const [editing, setEditing] = useState(false)
  const [location, setLocation] = useState<HomeLocation>()
  const [error, setError] = useState('')
  const [locationRequest, setLocationRequest] = useState(0)
  const { roles } = useAgentRoles()
  const role = roles.find((r) => agentRoleRefsEqual(r, p.roleRef))
  useEffect(() => {
    let live = true
    setError('')
    void window.cclinkStudio.ownerProfiles
      .locateHomes()
      .then((all) => {
        if (live) setLocation(all[p.id])
      })
      .catch((e) => live && setError(String(e)))
    return () => {
      live = false
    }
  }, [p.id, locationRequest])
  return (
    <>
      <div className="own-settings-row">
        <OwnerAvatar p={p} size={32} />
        <b>{p.name}</b>
        <span>{p.duty}</span>
        <button onClick={() => setEditing(!editing)}>编辑资料</button>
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
      {(location?.status === 'missing' || error) && (
        <button onClick={() => setLocationRequest((n) => n + 1)}>重新定位目录</button>
      )}
      <code>
        {location?.path ?? (p.workspaceHome.kind === 'local' ? p.workspaceHome.path : '')}
      </code>
      {error && <small role="alert">{error}</small>}
      <p>类型 ≠ 实例。此 Bot 永久绑定本项目。其他项目可用同一类型新建独立 Bot。</p>
    </>
  )
}

function Permissions({ p }: { p: OwnerProfile }) {
  const [sandbox, setSandbox] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void window.cclinkStudio.ownerProfiles
      .sandboxStatus()
      .then((status) => live && setSandbox(sandboxLabels[status]))
      .catch((e) => live && setSandbox('探测失败：' + String(e)))
    return () => {
      live = false
    }
  }, [])
  async function change(level: OwnerLevel) {
    setSaving(true)
    setError('')
    const { name, avatar, duty, roleRef } = p
    try {
      await useOwnerProfiles.getState().update(p.id, { name, avatar, duty, roleRef, level })
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <fieldset className="own-people-levels" disabled={saving}>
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
      <button disabled={saving || p.level === 'ask'} onClick={() => void change('ask')}>
        一键降到逐项确认
      </button>
      <p className="own-security-floor">
        付款、验证码、签名、账号权限变更、未经约定的公开发布和范围外删除等敏感操作始终需要确认。
      </p>
      <p data-owner-sandbox>系统命令沙箱 · {sandbox || '正在探测…'}</p>
      {error && <p role="alert">{error}</p>}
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

export function OwnerInstanceSettings({ ownerId }: { ownerId: string }) {
  const p = useOwnerProfiles((s) => s.items.find((item) => item.id === ownerId))
  const profileError = useOwnerProfiles((s) => s.error)
  const loaded = useOwnerProfiles((s) => s.loaded)
  const prefs = useOwnerPrefs((s) => s.prefs)
  const board = useRuntimeQuotaStore((s) => s.board)
  const prefsError = useOwnerPrefs((s) => s.error)
  useEffect(() => {
    void useOwnerMemory.getState().load(ownerId)
    void useOwnerPrefs.getState().load()
  }, [ownerId])
  useEffect(() => {
    if (!p) return
    const { tabs, updateTabTitle } = useTabStore.getState()
    for (const tab of tabs) {
      if (tab.ownerAffair?.ownerId !== ownerId) continue
      const title = p.name + (tab.ownerAffair.view === 'settings' ? ' · 设置' : '')
      if (tab.title !== title) updateTabTitle(tab.id, title)
    }
  }, [ownerId, p])
  if (!p) return <p>{profileError || (loaded ? '这个 Bot 已不存在。' : '读取中…')}</p>
  const unavailable = prefsError || '正在读取全局默认…'
  const group = (name: (typeof GROUPS)[number], children: ReactNode) => (
    <section id={'owner-setting-' + GROUPS.indexOf(name)} aria-label={name}>
      <h2>{name}</h2>
      {children}
    </section>
  )
  return (
    <section
      className="owner-dialog owner-host-tab"
      aria-label="Bot 实例设置"
      data-owner-settings={p.id}
    >
      <div className="own-instance-layout">
        <nav aria-label="Bot 设置分组">
          {GROUPS.map((name, i) => (
            <button
              key={name}
              onClick={() =>
                document.getElementById('owner-setting-' + i)?.scrollIntoView({ block: 'start' })
              }
            >
              {name}
            </button>
          ))}
          <GlobalLink />
        </nav>
        <main className="own-instance-body">
          <h1>{p.name} · 设置</h1>
          {group('基本身份', <Identity p={p} />)}
          {group(
            '描述文件',
            <>
              <p>在描述.md 记录职责、方法和交付格式。编辑描述不授予权限。</p>
              <OwnerDescriptionEditor ownerId={ownerId} visible />
            </>,
          )}
          {group('记忆', <OwnerMemorySettings key={ownerId} ownerId={ownerId} />)}
          {group('权限与安全', <Permissions p={p} />)}
          {group(
            '运行时与主聊天',
            <>
              {prefs ? (
                (['coordinate', 'research'] as const).map((kind) => (
                  <p key={kind}>
                    {kind === 'coordinate' ? '统筹' : '检索取证'} · 继承全局 ·{' '}
                    {(prefs.runtimeFixed[kind]
                      ? prefs.runtimes[kind].slice(0, 1)
                      : prefs.runtimes[kind]
                    )
                      .map((slot) => {
                        const [nodeId] = slot.split('/')
                        const runtime = board?.nodes
                          .find((node) => node.nodeId === nodeId)
                          ?.runtimes.find((r) => ownerSlotId(nodeId, r.runtimeId) === slot)
                        return (
                          slotTitle(slot) +
                          '（' +
                          (runtime ? RUNTIME_STATUS[runtime.status].label : '尚无状态') +
                          '）'
                        )
                      })
                      .join(' → ')}
                    {prefs.runtimeFixed[kind] && '（固定）'}
                  </p>
                ))
              ) : (
                <p>{unavailable}</p>
              )}
              <div className="own-settings-row">
                <OwnerDeskContext ownerId={ownerId} />
              </div>
              <p>单 Bot 算力位覆写即将提供。</p>
            </>,
          )}
          {group(
            '交办默认',
            <>
              {prefs ? (
                <>
                  <p>保存位置 · {prefs.saveLocation.path}</p>
                  {prefs.saveLocation.error && <p role="alert">{prefs.saveLocation.error}</p>}
                  <p>每件交办联网上限 · {prefs.webLimit} 次</p>
                  <p>
                    常用来源 ·{' '}
                    {[
                      prefs.sources.github && 'GitHub',
                      prefs.sources.docs && '官方文档',
                      prefs.sources.thirdParty && '论文与第三方博客',
                    ]
                      .filter(Boolean)
                      .join('、') || '未选择'}
                  </p>
                </>
              ) : (
                <p>{unavailable}</p>
              )}
              <p>继承全局默认，每件交办仍须确认约定。单 Bot 联网上限覆写即将提供。</p>
              <GlobalLink />
            </>,
          )}
          {group(
            '通知与提醒',
            <>
              <p>
                {prefs
                  ? '全局红点提醒 · ' + (prefs.reminders.topbarCount ? '开启' : '关闭')
                  : unavailable}
              </p>
              <p>单 Bot 免打扰即将提供。</p>
              <GlobalLink />
            </>,
          )}
          {group('诊断与审计', <Audit p={p} />)}
          {group(
            '启停与删除',
            <>
              <div className="own-settings-row">
                <OwnerLifecycleActions p={p} />
              </div>
              <DeleteOwner key={ownerId} p={p} />
            </>,
          )}
        </main>
      </div>
    </section>
  )
}
