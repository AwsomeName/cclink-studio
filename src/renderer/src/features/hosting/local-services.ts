import type { LocalService } from '@shared/backend-hosting'
import type { CustomStatus } from '@shared/ipc/personal-app'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCustomNavigation } from '../personal-app/custom-navigation'
import { useCatalogProjection } from '../personal-app/hosting-catalog'
import { useSite } from '../personal-app/RegisteredApplication'

export function checklistStatus(svc?: CustomStatus['service']) {
  return !svc
    ? '待核验'
    : svc.running
      ? '运行中'
      : svc.phase
        ? '准备中'
        : svc.cached
          ? '已停止'
          : '未安装'
}
type ServiceRow = { id: LocalService; name: string; status: string }
export function readLocalServices(root: string) {
  const { generation, activeWorkspaceRef: ref } = useWorkspaceStore.getState()
  const rows: ServiceRow[] = []
  if (ref.kind !== 'local' || ref.path !== root) return rows
  const matches = (s: { root?: string; generation?: number }) =>
    s.root === root && s.generation === generation
  const snapshot = useCatalogProjection.getState()
  const state = matches(snapshot) ? snapshot.state : undefined
  const managed = state?.managed
  const site = useSite.getState().site
  const active = useCustomNavigation.getState().current
  const svc = active && matches(active) ? active.state.service : undefined
  if (managed)
    rows.push({
      id: 'managed',
      name: '管理后台 API',
      status: managed.running ? '运行中' : managed.cached ? '已安装' : '待安装',
    })
  if (site && matches(site))
    rows.push({
      id: 'registered',
      name: site.application.name,
      status: useTabStore.getState().tabs.some((t) => t.id === site.tabId) ? '已打开' : '待核验',
    })
  if (state?.checklistDeclared || svc || (active && matches(active) && active.state.serviceError))
    rows.push({ id: 'checklist', name: '发版测试清单', status: checklistStatus(svc) })
  if (state) rows.push({ id: 'tasks', name: '后台任务', status: '一次性任务' })
  return rows
}
export function useLocalServices(root: string) {
  useWorkspaceStore((s) => s.generation)
  useCatalogProjection((s) => (s.root === root ? s.state : undefined))
  const id = useSite((s) => (s.site?.root === root ? s.site : undefined))?.tabId
  useTabStore((s) => !!id && s.tabs.some((t) => t.id === id))
  useCustomNavigation((s) => (s.current?.root === root ? s.current.state : undefined))
  return readLocalServices(root)
}
