import { it, expect } from 'vitest'
import { migrateHostingTab, mergeHostingTabs } from './hosting-tab-migration'
import { normalizeRecentlyClosedSection } from '../tab-recovery/recently-closed-model'
it('preserves the active target, pinned position and unrelated entries across upgrades', () => {
  const legacy = ['workspace-services', 'workspace-apps', 'cloud-services']
  const tabs = legacy.map((type, i) => ({ type, id: type, pinned: !i, ...migrateHostingTab(type) }))
  const once = mergeHostingTabs(tabs, 'cloud-services')
  expect(once).toMatchObject([
    {
      id: 'cloud-services',
      type: 'backend-hosting',
      pinned: true,
      hostingTarget: { platform: 'cloudflare' },
    },
    { type: 'settings', settingsSection: 'personalization' },
  ])
  expect(mergeHostingTabs(once, 'cloud-services')).toEqual(once)
  const batches = normalizeRecentlyClosedSection({
    version: 1,
    batches: [
      {
        id: 'batch',
        reason: 'close',
        closedAt: 1,
        activeTabIdBefore: 'workspace-services',
        entries: legacy.map((tabType, index) => ({
          id: tabType,
          index,
          tabType,
          title: tabType,
          icon: 'x',
          snapshot: {},
        })),
      },
    ],
  })
  expect(batches[0].entries).toMatchObject([
    { tabType: 'backend-hosting', snapshot: { hostingTarget: { platform: 'local-service' } } },
    { tabType: 'settings', snapshot: { settingsSection: 'personalization' } },
  ])
})
