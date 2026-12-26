import { useEffect, useState, useMemo } from 'react'
import { localWorkspaceRef, sameWorkspaceIdentity } from '@shared/workspace-ref'
import type { FsSearchWorkspaceResult } from '@shared/ipc/fs'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import { revealCurrentWorkspaceWorkbench } from '../../stores/app-page-store'
import { useOwners } from '../owner/owner-store'
import { useOwnerProfiles } from '../owner/owner-profiles-store'
import { openOwnerAffair, openOwnerDesk, affairTitle } from '../owner/owner-workbench'
import { isSettingsWorkspace, useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeOf, homePath } from '../owner/affair-home'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { matchesConversationSearch } from '../agent-conversations/local-session-sidebar'
import { isOwnerConversationId } from '@shared/owner/profile'
import { visitConversation } from '../agent-conversations/visit-conversation'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { homeErrorReason as errorReason } from '../workspace-open/home-error'
import { openLocalFile } from '../local-browse/open-local-path'
import { getEditorContextSurface } from '../context-actions/editor-context-surface'
import { matches, type SearchRow } from './search-model'

export const projectName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

async function openResult(root: string, path?: string, query?: string) {
  const ref = localWorkspaceRef(root)
  const current = () => sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, ref)
  if (!current()) await openWorkspaceRef(ref)
  if (!current()) throw Error('项目已切换，请重试')
  revealCurrentWorkspaceWorkbench(isSettingsWorkspace(ref))
  if (!path) return
  const id = await openLocalFile(path, { workspaceOnly: true })
  if (!id) throw Error('文件未打开，请确认文件仍在项目中')
  if (!query) return
  for (let n = 0; n < 100; n++) {
    if (!current() || useTabStore.getState().activeTabId !== id) return
    const surface = getEditorContextSurface(id)
    if (surface) {
      surface.openFind(query)
      return
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
}

interface Scan {
  key: string
  result?: FsSearchWorkspaceResult
  error?: string
}
export function useLocalResults(enabled: boolean, query: string, all: boolean) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const generation = useWorkspaceStore((s) => s.generation)
  const path = ref.kind === 'local' ? ref.path : null
  const [scan, setScan] = useState<Scan>()
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify([path, generation, query, all, attempt])
  const shouldScan = enabled && !!query && !!path
  useEffect(() => {
    if (!shouldScan) {
      setScan(undefined)
      return
    }
    let stale = false
    const timeout = setTimeout(() => {
      void useFsStore
        .getState()
        .searchFiles(query, crypto.randomUUID(), all ? 'registered' : 'current')
        .then(
          (result) => {
            if (!stale) setScan({ key, result })
          },
          (cause) => {
            if (!stale) setScan({ key, error: errorReason(cause) })
          },
        )
    }, 180)
    return () => {
      stale = true
      clearTimeout(timeout)
    }
  }, [key, query, all, shouldScan])
  const data = scan?.key === key ? scan : undefined
  const tabs = useTabStore((s) => s.tabs)
  const conversations = useAgentStore((s) => s.conversations)
  const affairs = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const rows = useMemo(() => {
    const list: SearchRow[] = []
    if (!enabled || !path) return list
    const roots = data?.result?.roots ?? [path]
    const names = new Set<string>()
    for (const t of [...tabs].reverse()) {
      if (
        !t.workspaceRef ||
        !sameWorkspaceIdentity(t.workspaceRef, ref) ||
        !matches(query, t.title)
      )
        continue
      names.add(t.title)
      list.push({
        id: 'tab:' + t.id,
        kind: '标签页',
        title: t.title,
        description: projectName(path),
        action: () => {
          revealCurrentWorkspaceWorkbench(isSettingsWorkspace(ref))
          return activateOrFocusTab(t.id, revealTabFromConversation)
        },
      })
    }
    for (const chat of Object.values(conversations).sort((a, b) => b.updatedAt - a.updatedAt)) {
      const local = chat.runtime.workspaceRef
      if (
        chat.archivedAt ||
        isOwnerConversationId(chat.id) ||
        local?.kind !== 'local' ||
        !roots.includes(local.path)
      )
        continue
      let snippet = ''
      if (!matchesConversationSearch(chat, query)) {
        for (const msg of chat.messages) {
          for (const block of msg.content) {
            if (block.type !== 'text') continue
            const at = block.text.toLowerCase().indexOf(query.toLowerCase())
            if (at >= 0) {
              snippet = block.text.slice(Math.max(0, at - 34), at + 85)
              break
            }
          }
          if (snippet) break
        }
        if (!snippet) continue
      }
      list.push({
        id: 'chat:' + chat.id,
        title: chat.title,
        description: projectName(local.path) + '  ' + snippet,
        kind: '会话',
        action: () => visitConversation(chat.id),
      })
      if (list.length >= 30) break
    }
    if (!query) return list.slice(0, 12)
    for (const bot of profiles) {
      const root = homePath(homeOf(bot), spaces)
      if (
        bot.status !== 'active' ||
        !root ||
        !roots.includes(root) ||
        !matches(query, 'Bot', bot.name)
      )
        continue
      list.push({
        id: 'bot:' + bot.id,
        title: bot.name,
        description: projectName(root),
        kind: 'Bot',
        action: async () => {
          await openResult(root)
          await openOwnerDesk(bot.id)
        },
      })
    }
    for (const affair of affairs) {
      const root = homePath(homeOf(affair), spaces)
      if (!root || !roots.includes(root) || !matches(query, '交办', affair.title, affair.goal))
        continue
      list.push({
        id: 'affair:' + affair.id,
        title: affairTitle(affair),
        description: projectName(root) + ' · ' + affair.goal.slice(0, 100),
        kind: '交办',
        action: async () => {
          await openResult(root)
          openOwnerAffair(affair.id)
        },
      })
    }
    for (const root of roots) {
      if (matches(query, projectName(root)))
        list.push({
          id: 'project:' + root,
          title: projectName(root),
          description: root,
          kind: '项目',
          action: () => openResult(root),
        })
    }
    for (const item of data?.result?.results ?? []) {
      const root: string = item.root ?? path
      if (
        !item.line &&
        root === path &&
        names.has(item.name) &&
        tabs.some((t) => t.title === item.name && t.filePath === item.path)
      )
        continue
      list.push({
        id: 'file:' + item.path + ':' + (item.line ?? ''),
        title: item.name + (item.line ? ' · ' + item.line : ''),
        description:
          projectName(root) +
          ' / ' +
          item.path.slice(root.length + 1) +
          (item.snippet ? '  ·  ' + item.snippet : ''),
        kind: item.line ? '正文' : /\.(?:work|longterm)\.md$/.test(item.name) ? '工作' : '文件',
        action: () => openResult(root, item.path, item.line ? query : undefined),
      })
    }
    return list
  }, [enabled, path, data, ref, query, conversations, tabs, profiles, affairs, spaces])
  const hint = !path
    ? '请选择本地项目'
    : shouldScan && !data
      ? '正在搜索文件与正文…'
      : (data?.error ??
        (data?.result?.skippedRoots
          ? '部分项目不可访问'
          : data?.result?.truncated
            ? '仅显示部分结果 · 正文检索限小型文本文件'
            : ''))
  // searchFiles 以拒绝表示失败。部分项目不可访问或结果截断仍属于成功返回。
  const failed = shouldScan && data?.error !== undefined
  const retry = () => {
    if (failed) setAttempt((n) => n + 1)
  }
  return { rows, hint, failed, retry, project: path ? projectName(path) : '当前项目' }
}
