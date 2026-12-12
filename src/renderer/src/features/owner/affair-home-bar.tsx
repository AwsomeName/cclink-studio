import { useEffect, useState } from 'react'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeLabel, homeNotRead, homeOf, homePath } from './affair-home'
import type { Affair } from './affair'

/**
 * Where the affair is: the project its folder is in (ADR 0051). It shows up only in that
 * project's 交办 list; the folder gives no Bot read access to the rest of the project.
 */
export function AffairHomeBar({ a }: { a: Affair }) {
  const spaces = useFixedSpacesStore((s) => s.spaces)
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
  const notRead = homeNotRead(home, homePath(home, spaces), agreed, grants)
  return (
    <div
      className="own-home-bar"
      role="group"
      aria-label="所在项目"
      data-affair-home-bar={a.id}
      data-home-not-read={notRead || undefined}
    >
      <span>
        所在项目 <b>{homeLabel(home)}</b>
      </span>
      {a.directory && <small title={a.directory.path}>文件在 {a.directory.path}</small>}
      <small>
        {notRead
          ? '约定不会读「' +
            homeLabel(home) +
            '」的其他文件：所在项目不给读取权限。要用就在交办页告诉 Bot 把它加入约定。'
          : '交办文件夹在这个项目里；Bot 能读项目里的什么，看约定。'}
      </small>
    </div>
  )
}
