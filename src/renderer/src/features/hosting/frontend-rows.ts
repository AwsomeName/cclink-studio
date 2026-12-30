import type { FrontendEntry } from '@shared/ipc/project-frontends'
import { useTabStore } from '../../stores/tab-store'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { useToastStore } from '../../components/common/Toast'
import { openLocalFile } from '../local-browse/open-local-path'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { closeFrontendLanding } from '../personal-app/hosting-navigation'
import { frontendTab } from './frontend-tab'
import { usePages } from './frontend-store'

const opening = new Set<string>()
function pageName(entry: FrontendEntry) {
  return entry.kind === 'url' ? entry.name : entry.name || entry.path.split('/').at(-1)!
}
export function useFrontendRows(root: string) {
  const pages = usePages(root)
  const { data, current } = pages
  const tabs = useTabStore((s) => s.tabs)
  const activeId = useTabStore((s) => s.activeTabId)
  const active = tabs.find((t) => t.id === activeId && frontendTab(t, root))
  const registered = data?.entries ?? []
  const seen = new Set(registered.flatMap((e) => (e.kind === 'html' ? [e.path] : [])))
  const rows: FrontendEntry[] = []
  for (const tab of tabs) {
    if (!tab.filePath || !frontendTab(tab, root)) continue
    const path = tab.filePath.slice(root.length + 1)
    if (seen.has(path)) continue
    seen.add(path)
    const entry = { kind: 'html' as const, id: '', path }
    if (tab.filePath === active?.filePath) rows.unshift(entry)
    else rows.push(entry)
  }
  rows.push(...registered)
  const names = new Map<string, number>()
  for (const row of rows) names.set(pageName(row), (names.get(pageName(row)) ?? 0) + 1)
  function describe(entry: FrontendEntry) {
    const name = pageName(entry)
    const html = entry.kind === 'html'
    const detail = html ? entry.path : entry.url.split(/[?#]/)[0]
    return {
      key: html ? 'html:' + entry.path : 'url:' + entry.id,
      name,
      detail,
      suffix:
        names.get(name)! > 1
          ? html
            ? entry.path.split('/').at(-2)
            : new URL(entry.url).host
          : undefined,
      selected: html
        ? active?.filePath === root + '/' + entry.path
        : active?.hostingEntryId === entry.id,
      missing: html && data?.missing.includes(entry.id),
    }
  }
  async function launch(entry: FrontendEntry, valid = current) {
    const key = JSON.stringify([root, pages.generation, describe(entry).key])
    if (!valid() || opening.has(key)) return
    opening.add(key)
    try {
      if (entry.kind === 'html') {
        await openLocalFile(root + '/' + entry.path, {
          workspaceOnly: true,
          restoreHtmlView: 'browser',
          current: valid,
        })
      } else {
        const store = useTabStore.getState()
        const browsers = store.tabs.filter(
          (t) =>
            t.workspaceRef?.kind === 'local' &&
            t.workspaceRef.path === root &&
            t.type === 'browser',
        )
        const existing =
          browsers.find(
            (t) =>
              t.hostingEntryId === entry.id &&
              (!t.hostingEntryUrl || t.hostingEntryUrl === entry.url),
          ) ?? browsers.find((t) => !t.hostingEntryId && t.initialUrl === entry.url)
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
      }
      const opened = useTabStore.getState().getActiveTab()
      if (current() && opened && opened.type !== 'frontend-hosting' && frontendTab(opened, root))
        closeFrontendLanding(root)
    } catch {
      if (valid()) useToastStore.getState().show('页面打开失败，请重试', 'error')
    } finally {
      opening.delete(key)
    }
  }
  const first = registered.find((e) => e.kind === 'html' && !data?.missing.includes(e.id))
  return { pages, rows, describe, launch, first, root }
}
