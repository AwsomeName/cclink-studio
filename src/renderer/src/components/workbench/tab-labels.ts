import type { Tab } from '../../types'
import type { BrowserTabState } from '../../stores/browser-store'
import { getBrowserDisplayTitle } from '../sidebar/browser-sidebar-view-model'

function splitPathSegments(rawPath: string | undefined): string[] {
  if (!rawPath) return []
  return rawPath
    .trim()
    .replace(/[\\/]+$/u, '')
    .split(/[\\/]+/u)
    .filter(Boolean)
}

/** 提取网页域名（去掉前导 www.）；非 http(s) 地址返回 null。 */
export function extractBrowserDomain(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.host.replace(/^www\./i, '') || null
  } catch {
    return null
  }
}

/**
 * 提取文件或终端标签用于同名区分的目录层级（从根到最近一级目录）。
 * 文件去掉末尾文件名；终端直接使用 cwd 各级目录（末级即第一层）。
 * 非文件/终端标签返回 null。
 */
export function extractTabDirectorySegments(tab: Tab): string[] | null {
  if (tab.type === 'terminal' || tab.type === 'terminal-record') {
    const cwd =
      tab.terminal?.runtime.cwd ??
      tab.terminalRecord?.runtime.cwd ??
      (tab.workspaceRef && tab.workspaceRef.kind !== 'global' ? tab.workspaceRef.path : undefined)
    return splitPathSegments(cwd)
  }

  if (tab.type === 'remote-file') {
    return splitPathSegments(tab.remoteFile?.path ?? tab.filePath).slice(0, -1)
  }

  if (tab.type === 'hardware-gerber') {
    return splitPathSegments(tab.hardwareGerber?.packagePath ?? tab.filePath).slice(0, -1)
  }

  if (tab.type === 'part') {
    if (!tab.filePath) return null
    const segments = splitPathSegments(tab.filePath)
    return segments.at(-1) === tab.title ? segments.slice(0, -1) : segments
  }

  if (tab.type === 'browser') {
    if (!tab.filePath) return null
    return splitPathSegments(tab.filePath).slice(0, -1)
  }

  if (tab.filePath) {
    return splitPathSegments(tab.filePath).slice(0, -1)
  }

  if (tab.type === 'editor' || tab.type === 'file-preview' || tab.type === 'preview') {
    return []
  }

  return null
}

function getBaseTabTitle(
  tab: Tab,
  browserTabs: Partial<Record<string, Pick<BrowserTabState, 'title' | 'url'>>>,
): string {
  if (tab.type === 'workspace-home') return '项目首页'
  if (tab.type === 'browser') {
    return getBrowserDisplayTitle(tab.title, browserTabs[tab.id]?.title)
  }
  return tab.title
}

/**
 * 计算同一组内每个标签的展示标题：
 * - 文件/终端同名时在标题前补上级目录（仍相同则继续向上取，直到区分或到根）；
 * - 网页标题相同但域名不同时在标题后补 ` · 域名`。
 */
export function buildTabDisplayLabels(
  tabs: readonly Tab[],
  browserTabs: Partial<Record<string, Pick<BrowserTabState, 'title' | 'url'>>> = {},
): Record<string, string> {
  const labels: Record<string, string> = {}
  const fileOrTermGroups = new Map<
    string,
    Array<{ id: string; baseTitle: string; dirs: string[] }>
  >()
  const webGroups = new Map<
    string,
    Array<{ id: string; baseTitle: string; domain: string | null }>
  >()

  for (const tab of tabs) {
    const baseTitle = getBaseTabTitle(tab, browserTabs)
    labels[tab.id] = baseTitle

    if (tab.type === 'workspace-home') continue

    const url = tab.type === 'browser' ? (browserTabs[tab.id]?.url ?? tab.initialUrl) : undefined
    const domain = tab.type === 'browser' && !tab.filePath ? extractBrowserDomain(url) : null

    if (tab.type === 'browser' && !tab.filePath) {
      const group = webGroups.get(baseTitle)
      const item = { id: tab.id, baseTitle, domain }
      if (group) group.push(item)
      else webGroups.set(baseTitle, [item])
      continue
    }

    const dirs = extractTabDirectorySegments(tab)
    if (dirs !== null) {
      const group = fileOrTermGroups.get(baseTitle)
      const item = { id: tab.id, baseTitle, dirs }
      if (group) group.push(item)
      else fileOrTermGroups.set(baseTitle, [item])
    }
  }

  for (const entries of webGroups.values()) {
    if (entries.length < 2) continue
    const distinctDomains = new Set(entries.map((entry) => entry.domain?.toLowerCase() ?? ''))
    if (distinctDomains.size < 2) continue
    for (const entry of entries) {
      if (entry.domain) {
        labels[entry.id] = `${entry.baseTitle} · ${entry.domain}`
      }
    }
  }

  for (const entries of fileOrTermGroups.values()) {
    if (entries.length < 2) continue
    // 去掉共同的上级目录：项目根目录的文件不加前缀，只标出真正不同的部分。
    let common = 0
    while (
      entries.every(
        (entry) => entry.dirs.length > common && entry.dirs[common] === entries[0].dirs[common],
      )
    )
      common += 1
    for (const entry of entries) entry.dirs = entry.dirs.slice(common)
    const depths = entries.map((entry) => (entry.dirs.length > 0 ? 1 : 0))

    while (true) {
      const byPrefix = new Map<string, number[]>()
      entries.forEach((entry, idx) => {
        const depth = depths[idx]
        const prefix = depth > 0 ? entry.dirs.slice(-depth).join('/') : ''
        const bucket = byPrefix.get(prefix)
        if (bucket) bucket.push(idx)
        else byPrefix.set(prefix, [idx])
      })

      let progressed = false
      for (const bucket of byPrefix.values()) {
        if (bucket.length < 2) continue
        for (const idx of bucket) {
          if (depths[idx] < entries[idx].dirs.length) {
            depths[idx] += 1
            progressed = true
          }
        }
      }
      if (!progressed) break
    }

    entries.forEach((entry, idx) => {
      const depth = depths[idx]
      if (depth > 0) {
        labels[entry.id] = `${entry.dirs.slice(-depth).join('/')}/${entry.baseTitle}`
      }
    })
  }

  return labels
}
