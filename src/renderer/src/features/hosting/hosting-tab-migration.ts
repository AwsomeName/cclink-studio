import { companyProductId } from '@shared/backend-hosting'
import type { Tab } from '../../types'
import { workspaceRefKey } from '@shared/workspace-ref'

export function migrateHostingTab(type: string) {
  switch (type) {
    case 'workspace-apps':
      return { type: 'settings', settingsSection: 'personalization', title: '项目应用' } as const
    case 'workspace-services':
      return {
        type: 'backend-hosting',
        title: '后端',
        hostingTarget: { platform: 'local-service' },
      } as const
    case 'cloud-services':
      return {
        type: 'backend-hosting',
        title: '后端',
        hostingTarget: { platform: 'cloudflare' },
      } as const
  }
}

export function mergeHostingTabs<
  T extends Pick<Tab, 'id' | 'pinned' | 'workspaceRef'> & {
    type: string
    hostingTarget?: Parameters<typeof companyProductId>[0]
  },
>(tabs: T[], active?: string | null) {
  const result: T[] = []
  const positions = new Map<string, number>()
  for (const tab of tabs) {
    if (tab.type !== 'backend-hosting' && tab.type !== 'frontend-hosting') {
      result.push(tab)
      continue
    }
    const key =
      tab.type +
      ':' +
      (companyProductId(tab.hostingTarget) ?? '') +
      ':' +
      (tab.workspaceRef ? workspaceRefKey(tab.workspaceRef) : '')
    const pos = positions.get(key)
    if (pos === undefined) {
      positions.set(key, result.length)
      result.push(tab)
      continue
    }
    const first = result[pos]
    result[pos] = { ...(tab.id === active ? tab : first), pinned: first.pinned || tab.pinned }
  }
  return result
}
