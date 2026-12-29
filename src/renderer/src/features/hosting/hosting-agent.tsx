import { readCloud, useCloudChanges, useCloudSnapshot } from '../cloud-services/cloud-store'
import { useCallback, useLayoutEffect, useState } from 'react'
import { isWorkspaceFile } from '@shared/tab-workspace'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isRegisteredSite } from '@shared/registered-application'
import type { Tab, ActivityPanel } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isHtmlFilePath } from '../../utils/html-files'
import { boundConversationId } from '../../utils/conversation-workspace'
import { selectBrowserTabConversationTask } from '../agent-conversations/browser-task-binding'
import { useBoundTabAgent, useBoundTabNavigation } from '../agent-conversations/use-bound-tab-agent'
import type { HostingContext } from '../agent-conversations/bound-tab-context'

export function frontendTab(tab: Tab, root: string) {
  return (
    tab.type === 'frontend-hosting' ||
    tab.type === 'workspace-frontend' ||
    (tab.type === 'browser' && (!!tab.hostingEntryId || isRegisteredSite(tab.initialUrl))) ||
    ((tab.type === 'browser' || tab.type === 'editor') &&
      !tab.localExternal &&
      !!tab.filePath &&
      isWorkspaceFile(tab.filePath, root) &&
      isHtmlFilePath(tab.filePath))
  )
}
export function readHosting(): HostingContext | undefined {
  const tab = useTabStore.getState().getActiveTab()
  if (!tab || tab.workspaceRef?.kind !== 'local') return
  const root = tab.workspaceRef.path
  if (tab.type === 'backend-hosting') {
    const target = tab.hostingTarget
    const base = { 能力: '后端托管助手' }
    if (target?.platform === 'local-service')
      return { ...base, 名称: '本机后台服务与任务', 平台: '本机' }
    if (target?.platform === 'google-cloud-run')
      return { ...base, 名称: 'Google Cloud Run', 说明: '二期规划，尚未接入，操作暂不支持' }
    const data = readCloud(root)
    const item = target?.id ? data.items.find((i) => i.id === target.id) : data.items[0]
    if (!item || target?.add)
      return { ...base, 名称: 'Cloudflare', 视图: target?.add ? '添加服务' : '项目关联' }
    return {
      ...base,
      名称: item.alias,
      平台: 'Cloudflare',
      类型: item.kind,
      关联ID: item.id,
      环境: item.environment === 'production' ? '生产' : '测试',
      上次版本: item.last?.version,
      上次发布: item.history[0]?.phase,
      上次查询时间: item.last ? new Date(item.last.checked).toISOString() : undefined,
      说明: '上次记录，操作前重新核对',
    }
  }
  if (!frontendTab(tab, root)) return
  const path = tab.filePath?.slice(root.length + 1)
  let address = ''
  if (!path && tab.type === 'browser') {
    try {
      const url = new URL(useBrowserStore.getState().tabs[tab.id]?.url || tab.initialUrl || '')
      if (/^https?:$/.test(url.protocol)) address = url.origin + url.pathname
    } catch {
      /* no public address */
    }
  }
  const related = useTabStore.getState().tabs.filter((t) => !!path && t.filePath === tab.filePath)
  const narrow = tab.hostingNarrow || related.some((t) => t.hostingNarrow)
  return {
    能力: '前端托管助手',
    名称: path || address || (tab.type === 'browser' ? '关联页面' : tab.title),
    视图: tab.type === 'editor' ? '源码' : tab.type === 'browser' ? '预览' : '项目应用',
    视口: path || address ? (narrow ? '窄屏 390px' : '桌面') : undefined,
    未保存: related.some((t) => t.dirty),
    应用目录: '受保护的应用目录仅通过专用 Agent 修改',
  }
}
export function useHostingAgent(
  tab: Tab | undefined,
  panel: ActivityPanel | 'search',
  enabled: boolean,
) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const task = useBrowserTaskStore(
    (s) =>
      tab?.type === 'browser' &&
      selectBrowserTabConversationTask({
        tasks: Object.values(s.tasks),
        tabId: tab.id,
        workspaceKey: workspaceRefKey(ref),
      }),
  )
  const kind =
    enabled &&
    ref.kind === 'local' &&
    tab?.workspaceRef?.kind === 'local' &&
    tab.workspaceRef.path === ref.path &&
    !task
      ? tab.type === 'backend-hosting'
        ? 'backend'
        : panel === 'frontend-hosting' && frontendTab(tab, ref.path)
          ? 'frontend'
          : undefined
      : undefined
  useCloudChanges(
    enabled && ref.kind === 'local' && (kind === 'backend' || panel === 'backend-hosting')
      ? ref.path
      : undefined,
  )
  useBoundTabNavigation(tab, kind)
  const [state, set] = useState<{ key: string; id?: string; error?: string }>()
  const [attempt, retry] = useState(0)
  const reload = useCallback(() => retry((n) => n + 1), [])
  const key = JSON.stringify([kind, workspaceRefKey(ref), attempt])
  useLayoutEffect(() => {
    if (!kind) return
    let live = true
    void boundConversationId(ref, kind, kind).then(
      (id) => {
        if (live) set({ key, id })
      },
      () => {
        if (live) set({ key, error: '专属会话标识生成失败' })
      },
    )
    return () => {
      live = false
    }
  }, [key, kind, ref])
  const match = state?.key === key ? state : undefined
  useBoundTabAgent({
    ref: kind ? ref : undefined,
    tabId: kind ? tab!.id : '',
    title: kind === 'backend' ? '后端托管助手' : '前端托管助手',
    id: match?.id,
    error: match?.error,
    pending: !match,
    hosting: readHosting,
    contextHeader: HostingHeader,
    reload: match?.error ? reload : undefined,
  })
}

function HostingHeader() {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  useCloudSnapshot(
    tab?.type === 'backend-hosting' && tab.workspaceRef?.kind === 'local'
      ? tab.workspaceRef.path
      : '',
  )
  useBrowserStore((s) => (tab?.type === 'browser' ? s.tabs[tab.id]?.url : undefined))
  const info = readHosting()
  if (!info) return null
  return (
    <div className="bound-video-title">
      {info.能力} · {info.名称}
      <span>
        {[info.视图, info.视口, info.环境, info.上次版本, info.上次发布]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </div>
  )
}
