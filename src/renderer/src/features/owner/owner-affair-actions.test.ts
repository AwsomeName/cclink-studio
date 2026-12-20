import { afterEach, expect, it, vi } from 'vitest'
import { applyAffairAction, PAUSED_BY_USER } from './owner-affair-actions'
import { useOwners } from './owner-store'
import type { Affair } from './affair'

const initial = useOwners.getState()
afterEach(() => {
  useOwners.setState(initial, true)
  vi.unstubAllGlobals()
})

it('reports individual failures and retries only the remaining eligible affairs', async () => {
  const item = (id: string, ownerId = 'bot') =>
    ({ id, ownerId, title: '交办' + id, directory: { revision: 1 } }) as Affair
  const items = [
    item('a'),
    item('b'),
    item('c'),
    item('d', 'other'),
    { ...item('e'), closedAt: 10 },
  ]
  useOwners.setState({ items })
  const setPaused = vi
    .fn()
    .mockRejectedValueOnce(Error('目录缺失'))
    .mockRejectedValueOnce(Error('只读'))
    .mockImplementation(async (id: string, reason: string) => ({
      ...item(id),
      paused: { reason, at: 1 },
    }))
  vi.stubGlobal('window', {
    cclinkStudio: {
      ownerDirectories: { setPaused, list: async () => ({ items: [], errors: [] }) },
    },
  })
  const failed = await applyAffairAction('bot', 'pause')
  expect(failed).toEqual([
    { id: 'a', title: '交办a', message: '目录缺失' },
    { id: 'b', title: '交办b', message: '只读' },
  ])
  expect(setPaused.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c'])
  useOwners.setState({ items: [item('a'), item('b', 'other'), item('new')] })
  expect(await applyAffairAction('bot', 'pause', new Set(failed.map((item) => item.id)))).toEqual(
    [],
  )
  expect(setPaused).toHaveBeenCalledTimes(4)
  expect(setPaused).toHaveBeenLastCalledWith('a', PAUSED_BY_USER)
})
