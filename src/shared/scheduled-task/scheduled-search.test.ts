import { expect, it } from 'vitest'
import { scheduledSearchSummary, scheduledSearchReport } from './scheduled-search'
import { DEFAULT_POLICY, type WebSearchStatus } from '../web-search/web-search-types'

it('skips cooling services for scheduled runs and refuses a cooling single service', () => {
  const status = {
    enabled: true,
    state: 'ready',
    backends: { codex: true },
    policy: DEFAULT_POLICY,
    providers: [
      {
        id: 'you',
        verifiedAt: 'ok',
        enabled: true,
        cooldown: { status: 429, until: Date.now() + 60000 },
      },
      { id: 'exa', verifiedAt: 'ok', enabled: true },
    ],
  } as WebSearchStatus
  expect(scheduledSearchSummary(status)).toMatchObject({
    visible: ['exa'],
    summary: expect.stringContaining('冷却跳过 You.com'),
  })
  status.policy = { ...DEFAULT_POLICY, strategy: 'single' }
  expect(scheduledSearchSummary(status)).toEqual({ visible: [], reason: 'cooldown' })
  expect(
    scheduledSearchReport.parse({
      ...scheduledSearchSummary(status),
      used: [],
      failed: [],
      empty: [],
      succeeded: [],
    }),
  ).toHaveProperty('reason', 'cooldown')
  status.backends.codex = false
  expect(scheduledSearchSummary(status)).toEqual({ visible: [], reason: 'unauthorized' })
})
