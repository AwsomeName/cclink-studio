import type { Tab } from '../../types'
import { getBrowserDisplayTitle } from '../../components/sidebar/browser-sidebar-view-model'
import { resolveGroups, type GroupLayout } from '../editor-groups/editor-groups'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'

export function pageList(
  tabs: Tab[],
  active: string | null,
  layout: GroupLayout | undefined,
  placements: ReturnType<typeof useWorkbenchWindowStore.getState>['placements'],
  browserFields: (string | null | undefined)[],
  query: string,
) {
  const groups = resolveGroups(
    tabs.filter((tab) => !isDetachedFromMain(placements[tab.id])),
    active,
    layout,
  )
  const right = new Set(groups.split ? groups.right.tabs.map((tab) => tab.id) : [])
  const pages = tabs.flatMap((tab, i) => {
    if (tab.type === 'workspace-home') return []
    const title =
      tab.type === 'browser' ? getBrowserDisplayTitle(tab.title, browserFields[i * 2]) : tab.title
    const location =
      (tab.type === 'browser'
        ? (browserFields[i * 2 + 1] ?? tab.initialUrl)
        : (tab.remoteFile?.path ?? tab.filePath)) ?? ''
    return [
      {
        tab,
        title,
        location,
        side: right.has(tab.id) ? 'right' : 'left',
        detached: isDetachedFromMain(placements[tab.id]),
      },
    ]
  })
  const locations = new Map<string, string[]>()
  for (const page of pages) {
    const peers = locations.get(page.title)
    if (peers) peers.push(page.location)
    else locations.set(page.title, [page.location])
  }
  const needle = query.trim().toLowerCase()
  const rows = pages
    .filter((page) =>
      [page.title, page.location].some((value) => value.toLowerCase().includes(needle)),
    )
    .map((page) => ({
      ...page,
      hint: locationHint(page.location, locations.get(page.title)!, page.tab.type === 'browser'),
    }))
  return { groups, count: pages.length, rows }
}

// Use the shortest distinguishing directory suffix, or the host for different sites.
function locationHint(location: string, peers: string[], browser: boolean): string {
  if (!location || peers.length < 2) return ''
  if (browser) {
    try {
      const url = new URL(location)
      if (peers.some((peer) => peer !== location && new URL(peer).host === url.host))
        return url.host + url.pathname + url.search + url.hash
      return url.host
    } catch {
      return location
    }
  }
  const directory = (path: string) => path.replaceAll('\\', '/').split('/').slice(0, -1)
  const parts = directory(location)
  const others = peers.filter((peer) => peer !== location).map(directory)
  for (let n = 1; n < parts.length; n++) {
    const suffix = parts.slice(-n).join('/')
    if (!others.some((other) => other.slice(-n).join('/') === suffix)) return suffix
  }
  return parts.join('/') || '/'
}
