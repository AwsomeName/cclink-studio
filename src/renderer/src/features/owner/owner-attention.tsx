import { useAffairSelection } from './use-affair-selection'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useEffect, useRef, useState } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { homeGroups, homeLabel, homeOf, homePath } from './affair-home'
import { HomeSelect } from './affair-home-bar'
import { recheckHomes, useHomeLocations, useProfileLocations } from './home-locations'
import { HabitChip } from './owner-people'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { openReport } from './owner-quick-actions'
import { useAffairPresentations } from './use-affair-presentations'
import { markDeliveryViewed, useOwners } from './owner-store'
import { affairTitle, openOwnerAffair } from './owner-workbench'
import type { Affair } from './affair'
import type { OwnerProfile } from '@shared/owner/profile'

type Section = 'blocked' | 'news'
type Entry = Affair | OwnerProfile

export function EmployeeStatusItem() {
  const anchor = useRef<HTMLDivElement>(null)
  const generation = useWorkspaceStore((s) => s.generation)
  const [section, setSection] = useState<Section | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const items = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  const views = useAffairPresentations()
  const memory = useOwnerMemory((s) => s.entries)
  const locations = useHomeLocations()
  const profileLocations = useProfileLocations()
  useEffect(() => {
    setSection(null)
  }, [generation])
  useEffect(() => {
    for (const p of profiles)
      if (p.status === 'active' && !memory[p.id]) void useOwnerMemory.getState().load(p.id)
  }, [profiles, memory])
  const blocked = items.filter((a) => views[a.id].blockedOnYou)
  const news = items.filter((a) => views[a.id].unreadDelivery)
  const rules = profiles.filter((p) => p.status === 'active' && pendingMemory(memory[p.id]).length)
  const gray = news.length + rules.reduce((n, p) => n + pendingMemory(memory[p.id]).length, 0)
  const missing = items.filter((a) => locations[a.id]?.status === 'missing')
  const lostBots = profiles.filter((p) => profileLocations[p.id]?.status === 'missing')
  const repairs = missing.length + lostBots.length
  const rows = section
    ? [
        ...missing,
        ...(section === 'blocked' ? blocked : news).filter(
          (a) => locations[a.id]?.status !== 'missing',
        ),
      ]
    : []
  const selection = useAffairSelection(rows, 'attention-' + section)
  if (!profiles.some((p) => p.status === 'active') && !blocked.length && !gray && !repairs)
    return null
  const groups = homeGroups<Entry>(section === 'blocked' ? blocked : [...news, ...rules], {
    ...profileLocations,
    ...locations,
  })

  function toggle(next: Section) {
    recheckHomes()
    setError('')
    setSection(section === next ? null : next)
  }
  async function visit(a: Affair) {
    setBusy(true)
    setError('')
    try {
      const api = window.cclinkStudio.ownerDirectories
      const fresh = a.directory ? await api.get(a.id) : a
      const home = homeOf(fresh)
      const at = home.kind === 'personal' ? undefined : (await api.locateHomes())[a.id]
      if (home.kind !== 'personal' && !at) throw Error('项目位置尚未核实')
      const path = homePath(home, useFixedSpacesStore.getState().spaces, at)
      if (!path) throw Error('项目目录不可用，请先修复归属')
      const current = () => useWorkspaceStore.getState().activeWorkspaceRef
      const before = current()
      if (before.kind !== 'local' || before.path !== path)
        await openWorkspaceRef({ kind: 'local', path })
      const after = current()
      if (after.kind !== 'local' || after.path !== path) throw Error('项目切换已中断')
      useAppPageStore.getState().showWorkbench()
      if (section === 'news') openReport(fresh)
      else openOwnerAffair(a.id)
      setSection(null)
    } catch (e) {
      setError(String(e))
      recheckHomes()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div
        ref={anchor}
        className="status-bar-item status-bar-employees"
        data-employee-status={blocked.length + ':' + gray}
      >
        <button
          aria-haspopup="dialog"
          aria-expanded={section === 'blocked'}
          onClick={() => toggle('blocked')}
        >
          <i className={'status-bar-dot' + (blocked.length ? ' red' : '')} />
          卡住等处理：{blocked.length}
        </button>
        <button
          aria-haspopup="dialog"
          aria-expanded={section === 'news'}
          onClick={() => toggle('news')}
        >
          <i className="status-bar-dot gray" />
          有空再看：{gray}
        </button>
        {!!repairs && <button onClick={() => toggle('blocked')}>⚠ 需修复：{repairs}</button>}
      </div>
      <FloatingSurface
        anchorRef={anchor}
        open={!!section}
        onRequestClose={() => {
          if (!useContextMenuStore.getState().open) setSection(null)
        }}
        placement="top-start"
        role="dialog"
        className="own-attention"
        style={{ width: 380, maxHeight: '65vh' }}
      >
        <section aria-label="跨项目待处理">
          {!!repairs && (
            <section aria-label="需修复归属">
              <h3>需修复归属 ({repairs})</h3>
              {missing.map((a) => (
                <div key={a.id} data-home-lost={a.id} {...selection.row(a.id)}>
                  <span>
                    {homeLabel(homeOf(a))} · {affairTitle(a)}
                  </span>
                  <HomeSelect a={a} onError={setError} compact />
                </div>
              ))}
              {lostBots.map((p) => (
                <div key={p.id}>
                  <p>
                    {p.name} · 请恢复项目目录{' '}
                    {p.workspaceHome.kind === 'local'
                      ? p.workspaceHome.path
                      : homeLabel(p.workspaceHome)}
                    ，或从顶栏打开移动后的原项目。
                  </p>
                  {section === 'news' &&
                    p.status === 'active' &&
                    pendingMemory(memory[p.id]).map((e) => (
                      <HabitChip key={e.id} ownerId={p.id} e={e} />
                    ))}
                </div>
              ))}
            </section>
          )}
          <div role="group" aria-label="待处理分类">
            <button aria-pressed={section === 'blocked'} onClick={() => setSection('blocked')}>
              卡住等处理 ({blocked.length})
            </button>
            <button aria-pressed={section === 'news'} onClick={() => setSection('news')}>
              有空再看 ({gray})
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {groups
            .filter((g) => !g.missing)
            .map((g) => (
              <section key={g.key} data-home-group={g.key}>
                <h3>{g.title}</h3>
                {g.items.map((entry) =>
                  'goal' in entry ? (
                    <div key={entry.id} className="own-attention-row" {...selection.row(entry.id)}>
                      <button
                        data-attention-affair={entry.id}
                        disabled={busy}
                        onClick={() => void visit(entry)}
                      >
                        {affairTitle(entry)} <small>{views[entry.id].label}</small>{' '}
                        {section === 'news' && <small>打开报告</small>}
                      </button>
                      {section === 'news' && (
                        <>
                          {!!views[entry.id].unreadDelivery?.gaps && (
                            <small className="own-attention-gap">有缺口</small>
                          )}
                          <button onClick={() => markDeliveryViewed(entry)}>标为已读</button>
                        </>
                      )}
                    </div>
                  ) : (
                    <div key={entry.id}>
                      <b>{entry.name}</b>
                      {pendingMemory(memory[entry.id]).map((e) => (
                        <HabitChip key={e.id} ownerId={entry.id} e={e} />
                      ))}
                    </div>
                  ),
                )}
              </section>
            ))}
          {!groups.length && (
            <p>{section === 'blocked' ? '没有卡住的交办。' : '没有待看的交付或规则。'}</p>
          )}
        </section>
      </FloatingSurface>
    </>
  )
}
