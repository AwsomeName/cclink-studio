import type { FrontendEntry } from '@shared/ipc/project-frontends'
import type { WorkspaceFrontend } from '@shared/ipc/personal-app'
import { isRegisteredSite } from '@shared/registered-application'
import { useRef } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { openLocalFile } from '../local-browse/open-local-path'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { useHostingCatalog } from '../personal-app/HostingPage'
import { usePages } from './frontend-store'

export type RowEntry = FrontendEntry | (WorkspaceFrontend & { kind: 'app' })
export function useFrontendRows(root: string) {
  const pages = usePages(root)
  const catalog = useHostingCatalog(root)
  const { entries, state, managed, site, connected } = catalog
  const { data, scan, current } = pages
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const active =
    tab?.workspaceRef?.kind === 'local' && tab.workspaceRef.path === root ? tab : undefined
  const registered = new Set(data?.entries.flatMap((e) => (e.kind === 'html' ? [e.path] : [])))
  const rows: RowEntry[] = [
    ...entries
      .map((e) => ({ ...e, kind: 'app' as const }))
      .sort((a, b) => Number(b.id === state?.pinned) - Number(a.id === state?.pinned)),
    ...(data?.entries ?? []),
    ...(scan?.paths ?? [])
      .filter((path) => !registered.has(path))
      .map((path) => ({ kind: 'html' as const, id: '', path })),
  ]
  function describe(entry: RowEntry) {
    if (entry.kind === 'html')
      return {
        key: 'html:' + (entry.id || entry.path),
        name: entry.name || entry.path,
        badge: 'HTML',
        detail: entry.path,
        selected: active?.filePath === root + '/' + entry.path,
        missing: data?.missing.includes(entry.id),
      }
    if (entry.kind === 'url')
      return {
        key: 'url:' + entry.id,
        name: entry.name,
        badge: 'URL',
        detail: entry.url.split(/[?#]/)[0],
        selected: active?.hostingEntryId === entry.id,
      }
    const { id, name } = entry
    const selected =
      active?.frontendId === id ||
      (active?.type === 'browser' &&
        isRegisteredSite(active.initialUrl) &&
        (site ? id === 'registered' && site.tabId === active.id : id === 'managed'))
    const detail =
      id === 'managed'
        ? managed?.running
          ? '运行中'
          : managed?.cached
            ? '已安装'
            : '待安装'
        : id === 'registered'
          ? connected
            ? '已打开'
            : '仅连接'
          : id === 'legacy'
            ? state?.legacyEnabled
              ? '已启用'
              : '待预览'
            : '自定义应用'
    return {
      key: 'app:' + id,
      name,
      badge: '应用',
      selected,
      detail: (state?.pinned === id ? '默认 · ' : '') + detail,
    }
  }
  const opening = useRef(false)
  async function launch(entry: RowEntry, valid = current) {
    if (!valid() || opening.current) return
    opening.current = true
    try {
      if (entry.kind === 'app') return await catalog.launch(entry)
      if (entry.kind === 'html')
        return await openLocalFile(root + '/' + entry.path, {
          workspaceOnly: true,
          restoreHtmlView: 'browser',
          current: valid,
        })
      const store = useTabStore.getState()
      const tabs = store.tabs.filter(
        (t) =>
          t.workspaceRef?.kind === 'local' && t.workspaceRef.path === root && t.type === 'browser',
      )
      const existing =
        tabs.find(
          (t) =>
            t.hostingEntryId === entry.id &&
            (!t.hostingEntryUrl || t.hostingEntryUrl === entry.url),
        ) ?? tabs.find((t) => !t.hostingEntryId && t.initialUrl === entry.url)
      if (existing) {
        store.setHostingBrowser(existing.id, {
          hostingEntryId: entry.id,
          hostingEntryUrl: entry.url,
        })
        await activateOrFocusTab(existing.id)
      } else
        await openDefaultBrowserTab(
          { kind: 'local', path: root },
          { title: entry.name, initialUrl: entry.url, hostingEntryId: entry.id, current: valid },
        )
    } catch {
      if (valid()) catalog.message('页面打开失败，请重试')
    } finally {
      opening.current = false
    }
  }
  const first = rows.find((e) =>
    e.kind === 'app'
      ? e.id !== 'managed' || managed?.running
      : e.kind === 'html' && !data?.missing.includes(e.id),
  )
  return { pages, catalog, rows, describe, launch, first }
}
