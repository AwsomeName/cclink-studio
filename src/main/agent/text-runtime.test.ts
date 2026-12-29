import { it, expect, vi } from 'vitest'
import { runText, reportedModel } from './text-runtime'
const input = {
  purpose: 'test',
  order: ['agy', 'claude-local', 'codex', 'claude-code'] as const,
  prompt: 'test',
  signal: new AbortController().signal,
  validate: (s: string) => s === 'ok',
}
it('skips unavailable slots, retries invalid output once and records attribution', async () => {
  const probe = vi.fn().mockRejectedValueOnce(Error('missing'))
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ text: 'bad' })
    .mockResolvedValueOnce({ text: 'ok' })
  const result = await runText(input, probe, invoke)
  expect(result.engine.slot).toBe('codex')
  expect(result.attempts.map((a) => a.outcome)).toEqual(['skipped', 'failed', 'used'])
  expect(reportedModel({ modelUsage: { real: {} } })).toBe('real')
  expect(reportedModel({})).toBeUndefined()
})
it('bounds actual requests including failures, no retry on cancellation', async () => {
  const fail = vi.fn().mockRejectedValue(Error('offline'))
  await expect(runText(input, fail, fail)).rejects.toMatchObject({
    attempts: expect.arrayContaining([{ slot: 'agy', outcome: 'skipped', reason: '未就绪' }]),
  })
  const invoke = vi.fn().mockRejectedValue(Error('secret'))
  await expect(runText(input, vi.fn(), invoke)).rejects.toThrow('执行失败')
  expect(invoke).toHaveBeenCalledTimes(2)
  const c = new AbortController()
  const cancel = vi.fn(async () => {
    c.abort()
    throw Error()
  })
  await expect(runText({ ...input, signal: c.signal }, vi.fn(), cancel)).rejects.toThrow()
  expect(cancel).toHaveBeenCalledTimes(1)
})
