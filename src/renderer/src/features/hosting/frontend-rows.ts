import { sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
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
export function loopbackHint(value: string) {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, '')
    if (host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host))
      return '指向本机，非远程主机'
  } catch {
    /* incomplete form input */
  }
}
export function useFrontendRows(root: ProjectRef) {
  const relative = (path: string) =>
    path.replaceAll('\\', '/').slice(root.path.replace(/[\\/]+$/, '').length + 1)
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
    const path = relative(tab.filePath)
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
    const hint = root.kind === 'remote' && !html ? loopbackHint(entry.url) : undefined
    const detail = html ? entry.path : entry.url.split(/[?#]/)[0]
    return {
      key: html ? 'html:' + entry.path : 'url:' + entry.id,
      name,
      hint,
      detail: hint ? detail + ' · ' + hint : detail,
      suffix:
        hint ??
        (names.get(name)! > 1
          ? html
            ? entry.path.split('/').at(-2)
            : new URL(entry.url).host
          : undefined),
      selected: html
        ? !!active?.filePath && relative(active.filePath) === entry.path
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
        if (root.kind === 'remote') {
          if (!openRemoteFile(root, entry.path)) throw Error()
        } else
          await openLocalFile(root.path + '/' + entry.path, {
            workspaceOnly: true,
            restoreHtmlView: 'browser',
            current: valid,
          })
      } else {
        const store = useTabStore.getState()
        const browsers = store.tabs.filter(
          (t) =>
            t.workspaceRef && sameWorkspaceIdentity(t.workspaceRef, root) && t.type === 'browser',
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
          await openDefaultBrowserTab(root, {
            title: entry.name,
            initialUrl: entry.url,
            hostingEntryId: entry.id,
            current: valid,
          })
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
