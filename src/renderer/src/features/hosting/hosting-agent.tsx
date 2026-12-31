import { readBackends, useBackendList } from '../local-backends/local-backend-store'
import { stateLabels } from '@shared/local-backends'
import { phases } from '../cloud-services/deployment-phases'
import { readLocalServices, useLocalServices } from './local-services'
import { readCloud, useCloudSnapshot } from '../cloud-services/cloud-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { Tab, ActivityPanel } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { selectBrowserTabConversationTask } from '../agent-conversations/browser-task-binding'
import {
  useBoundProjectId,
  useBoundTabAgent,
  useBoundTabNavigation,
} from '../agent-conversations/use-bound-tab-agent'
import type { HostingContext } from '../agent-conversations/bound-tab-context'

import { frontendTab } from './frontend-tab'
import { readPages, usePageList } from './frontend-store'
export function readHosting(): HostingContext | undefined {
  const tab = useTabStore.getState().getActiveTab()
  if (!tab || tab.workspaceRef?.kind !== 'local') return
  const root = tab.workspaceRef.path
  if (tab.type === 'backend-hosting') {
    const target = tab.hostingTarget
    const base = { 能力: '后端托管助手' }
    if (target?.platform === 'add') return { ...base, 名称: '选择类型', 视图: '添加服务' }
    if (target?.platform === 'local-service') {
      if (target.add) return { ...base, 名称: '添加本地服务', 视图: '识别 Node 源码' }
      if (target.id) {
        const item = readBackends(root).items.find((i) => i.id === target.id)
        return item
          ? {
              ...base,
              名称: item.name,
              服务ID: item.id,
              平台: '本地服务',
              运行方式: '随项目运行',
              状态: stateLabels[item.state],
              端口: item.port,
              环境: item.environment === 'production' ? '生产' : '测试',
            }
          : { ...base, 名称: '本地服务', 状态: '待核验' }
      }
      const rows = readLocalServices(root)
      const row = target.service ? rows.find((r) => r.id === target.service) : rows[0]
      return { ...base, 名称: row?.name ?? '本机服务', 平台: '本机', 状态: row?.status ?? '待核验' }
    }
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
      上次发布: item.history[0] ? phases[item.history[0].phase] : undefined,
      上次查询时间: item.last ? new Date(item.last.checked).toISOString() : undefined,
      说明: '上次记录，操作前重新核对',
    }
  }
  if (!frontendTab(tab, root)) return
  const path = tab.filePath?.slice(root.length + 1)
  const entry = readPages(root)?.entries.find((e) =>
    e.kind === 'html' ? e.path === path : e.id === tab.hostingEntryId,
  )
  let address = ''
  if (!path && tab.type === 'browser') {
    try {
      const url = new URL(
        useBrowserStore.getState().tabs[tab.id]?.url || tab.hostingEntryUrl || tab.initialUrl || '',
      )
      if (/^https?:$/.test(url.protocol)) address = url.origin + url.pathname
    } catch {
      /* no public address */
    }
  }
  const related = useTabStore.getState().tabs.filter((t) => !!path && t.filePath === tab.filePath)
  const narrow = tab.hostingNarrow || related.some((t) => t.hostingNarrow)
  return {
    能力: '前端托管助手',
    名称:
      tab.type === 'frontend-hosting'
        ? '尚未选择页面'
        : entry?.name ||
          path?.split('/').at(-1) ||
          (tab.type === 'browser' ? '关联页面' : tab.title),
    路径: path,
    地址: address || undefined,
    视图: tab.type === 'editor' ? '源码' : tab.type === 'browser' ? '预览' : undefined,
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
  useBoundTabNavigation(tab, kind)
  const identity = useBoundProjectId(ref, kind)
  useBoundTabAgent({
    ref: kind ? ref : undefined,
    tabId: kind ? tab!.id : '',
    title: kind === 'backend' ? '后端托管助手' : '前端托管助手',
    ...identity,
    hosting: readHosting,
    contextHeader: HostingHeader,
  })
}

export function useHostingInfo() {
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  useLocalServices(
    tab?.hostingTarget?.platform === 'local-service' && tab.workspaceRef?.kind === 'local'
      ? tab.workspaceRef.path
      : '',
  )
  useBackendList(
    tab?.hostingTarget?.platform === 'local-service' && tab.workspaceRef?.kind === 'local'
      ? tab.workspaceRef.path
      : '',
  )
  useCloudSnapshot(
    tab?.type === 'backend-hosting' && tab.workspaceRef?.kind === 'local'
      ? tab.workspaceRef.path
      : '',
  )
  useBrowserStore((s) => (tab?.type === 'browser' ? s.tabs[tab.id]?.url : undefined))
  usePageList(tab?.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : '')
  return readHosting()
}
function HostingHeader() {
  const info = useHostingInfo()
  if (!info) return null
  return (
    <div className="bound-video-title">
      {info.名称}
      <span>
        {[
          info.路径,
          info.地址,
          info.视图,
          info.视口,
          info.平台,
          info.类型,
          info.运行方式,
          info.端口 ? ':' + info.端口 : undefined,
          info.环境,
          info.状态,
          info.上次发布,
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </div>
  )
}
