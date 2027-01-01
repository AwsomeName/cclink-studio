import { it, expect, vi } from 'vitest'
import { DiskBudget, margin } from './disk-budget'
it('serializes admission per volume at the exact 2 GB boundary, subtracting only unwritten bytes', async () => {
  let inFlight = 0,
    peak = 0
  const budget = new DiskBudget(async () => {
    peak = Math.max(++inFlight, peak)
    await Promise.resolve()
    inFlight--
    return margin + 5_000_000_000n
  })
  const results = await Promise.allSettled([
    budget.reserve('a', '/', '1', 5_000_000_000n),
    budget.reserve('b', '/', '1', 1n),
  ])
  expect(peak).toBe(1)
  expect(results[1]).toMatchObject({
    status: 'rejected',
    reason: { code: 'no_space', space: { shortfall: '1' } },
  })
  await budget.reserve('b', '/', '2', 5_000_000_000n)
  await budget.reserve('a', '/', '1', 3n)
  await budget.reserve('c', '/', '1', 4_999_999_997n)
  budget.release('a')
  await budget.reserve('d', '/', '1', 3n)
})
it('does not grant unknown or detached storage and releases the lock', async () => {
  const capacity = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error('unplugged'))
    .mockResolvedValue(margin)
  const budget = new DiskBudget(capacity)
  for (let i = 0; i < 2; i++)
    await expect(budget.reserve('id', '/', '1', 1n)).rejects.toMatchObject({
      code: 'capacity_unknown',
    })
  await budget.reserve('id', '/', '1', 0n)
})
