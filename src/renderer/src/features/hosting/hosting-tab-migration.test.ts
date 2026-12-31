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
it.each([
  { platform: 'local-service', id: 'service' },
  { platform: 'local-service', add: true },
  { platform: 'add' },
])('retains a recently closed hosting target %o', (hostingTarget) => {
  const tabs = [{ id: 'tab', type: 'backend-hosting', hostingTarget }]
  expect(mergeHostingTabs(tabs)).toEqual(tabs)
  const [batch] = normalizeRecentlyClosedSection({
    version: 1,
    batches: [
      {
        id: 'batch',
        reason: 'close',
        closedAt: 1,
        activeTabIdBefore: 'tab',
        entries: [
          {
            id: 'tab',
            index: 0,
            tabType: 'backend-hosting',
            title: '后端',
            icon: 'x',
            snapshot: { hostingTarget },
          },
        ],
      },
    ],
  })
  expect(batch.entries[0].snapshot).toMatchObject({ hostingTarget })
})

it('保留不同产品的固定标签，不与普通托管页合并', () => {
  const tabs = ['one', 'two'].map((id) => ({
    id,
    type: 'backend-hosting',
    pinned: true,
    hostingTarget: { platform: 'local-service', id, product: true },
  }))
  expect(mergeHostingTabs([...tabs, { id: 'other', type: 'backend-hosting' }])).toHaveLength(3)
})
