import { useEffect, useMemo, useState } from 'react'
import type { WorkspaceHome } from '@shared/owner/affair'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { acceptDirectory } from './owner-store'
import {
  homeKey,
  homeLabel,
  homeNotRead,
  homeOf,
  homeOptions,
  homePath,
  homeTitle,
} from './affair-home'
import { recheckHomes, useHomeLocations } from './home-locations'
import type { Affair } from './affair'

/**
 * 改归属 (ADR 0042 §2): the main process checks and stores the new home; nothing else moves. Used
 * in the affair's detail and on 全部交办 rows whose project cannot be found.
 */
export function HomeSelect({
  a,
  onError,
  compact = false,
}: {
  a: Affair
  onError: (message: string) => void
  /** On a list row: reads 改归属… and offers only the other homes. */
  compact?: boolean
}) {
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const openPaths = useOpenProjectsStore((s) => s.openProjectPaths)
  const recentRefs = useOpenProjectsStore((s) => s.recentWorkspaceRefs)
  const recentPaths = useMemo(
    () => recentRefs.flatMap((r) => (r.kind === 'local' ? [r.path] : [])),
    [recentRefs],
  )
  const at = useHomeLocations()[a.id]
  const [busy, setBusy] = useState(false)
  const home = homeOf(a)
  const options = homeOptions(spaces, openPaths, home, recentPaths)
  const move = (next: WorkspaceHome) => {
    setBusy(true)
    onError('')
    void window.cclinkStudio.ownerDirectories
      .setHome(a.id, next)
      .then((saved) => {
        acceptDirectory(saved)
        recheckHomes()
      })
      .catch((e) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }
  if (!a.directory) return null
  return (
    <select
      aria-label="改归属"
      className={compact ? 'own-home-select-compact' : undefined}
      value={compact ? '' : homeKey(home)}
      disabled={busy}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        const next = options.find((h) => homeKey(h) === e.target.value)
        if (next && homeKey(next) !== homeKey(home)) move(next)
      }}
    >
      {compact && (
        <option value="" disabled>
          改归属…
        </option>
      )}
      {(compact ? options.filter((h) => homeKey(h) !== homeKey(home)) : options).map((h) => (
        <option key={homeKey(h)} value={homeKey(h)} title={h.kind === 'local' ? h.path : undefined}>
          {homeKey(h) === homeKey(home)
            ? homeTitle(h, at)
            : homeLabel(h) +
              (h.kind === 'local' && !openPaths.includes(h.path) ? '（未打开）' : '')}
        </option>
      ))}
    </select>
  )
}

/**
 * The affair's home in its detail (ADR 0042 §2): which project's 交办 lists it, changeable at any
 * time, also while it is being advanced. Changing it moves nothing else: it grants no access and
 * leaves the agreement, the output folder and the run as they are.
 */
export function AffairHomeBar({ a }: { a: Affair }) {
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const at = useHomeLocations()[a.id]
  const [error, setError] = useState('')
  const home = homeOf(a)
  // Which folders the agreement reads, to say when it does not read the home (ADR 0042 §2.4).
  const agreed = a.research?.plan ? (a.research.plan.folders ?? []).map((f) => f.key) : undefined
  const agreedKey = agreed?.join('|')
  const [grants, setGrants] = useState<Array<{ id: string; path: string }>>([])
  useEffect(() => {
    if (agreedKey === undefined || !a.directory) return
    let live = true
    void window.cclinkStudio.ownerSources
      .list(a.id)
      .then((list) => live && setGrants(list.filter((g) => !g.error)))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [a.id, agreedKey, a.directory])
  const notRead = homeNotRead(home, homePath(home, spaces, at), agreed, grants)
  return (
    <div
      className={'own-home-bar' + (at?.status === 'missing' ? ' missing' : '')}
      role="group"
      aria-label="归属"
      data-affair-home-bar={a.id}
      data-home-status={at?.status ?? 'unchecked'}
      data-home-not-read={notRead || undefined}
    >
      <span>
        归属 <b>{homeTitle(home, at)}</b>
      </span>
      <HomeSelect a={a} onError={setError} />
      <small>
        {at?.status === 'missing'
          ? '原项目已移走或删除，认不出来了。选一个新的归属，它就回到那个项目的交办里。'
          : at?.status === 'moved'
            ? '项目已移到 ' + at.path + '，交办跟着过去了。'
            : notRead
              ? '约定不会读「' +
                homeTitle(home, at) +
                '」的文件：归属不给读取权限。要用就在右侧告诉 Bot 把它加入约定。'
              : '只决定出现在哪个项目的交办里，不给 Bot 读这个项目的权限；能读什么看约定。'}
      </small>
      {error && (
        <small role="alert" className="own-owner-bar-error">
          {error}
        </small>
      )}
    </div>
  )
}
