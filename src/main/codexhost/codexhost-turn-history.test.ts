import { describe, expect, it, vi } from 'vitest'
import { CodexHostClient, CodexHostError, CodexHostTooLargeError } from './codexhost-client'
import { readOlderTurns, readTurnPage } from './codexhost-turn-history'

const LIMIT = 4 * 1024 * 1024

/** A Host that pages real sizes and refuses, like the client, answers over 4 MB. */
function host(sizes: number[]) {
  const call = vi.fn(async (_method: string, params: Record<string, unknown> = {}) => {
    const at = Number(params['cursor'] ?? 0)
    const summary = params['itemsView'] === 'summary'
    const data = sizes.slice(at, at + Number(params['limit'])).map((size, index) => ({
      id: 't' + (at + index),
      itemsView: params['itemsView'],
      items: [{ type: 'agentMessage', text: 'x'.repeat(summary ? 10 : size) }],
    }))
    if (JSON.stringify(data).length > LIMIT) throw new CodexHostTooLargeError()
    const end = at + data.length
    return { data, nextCursor: end < sizes.length ? String(end) : null }
  })
  return { call }
}
const views = (turns: Record<string, unknown>[]) => turns.map((turn) => turn['itemsView'])

describe('CodexHost turn history', () => {
  it('asks for fewer turns when a page is too large, then for the summary of a huge turn', async () => {
    const client = host([3e6, 3e6, 3e6, 3e6, 3e6])
    expect((await readTurnPage(client, 't', 5))['data']).toHaveLength(1)
    const page = await readTurnPage(host([9e6, 1]), 't', 5)
    expect(page).toMatchObject({ data: [{ id: 't0', itemsView: 'summary' }], nextCursor: '1' })
  })

  it('opens a 100 MB conversation: no turn missing or doubled, the older ones as summaries', async () => {
    const sizes = Array.from({ length: 105 }, (_, index) => (index === 3 ? 8e6 : 1e6))
    const client = host(sizes)
    const turns = await readOlderTurns(client, 't', '0')
    expect(turns.map((turn) => turn['id'])).toEqual(sizes.map((_, index) => 't' + index))
    expect(views(turns).slice(0, 3)).toEqual(['full', 'full', 'full'])
    expect(turns[3]!['itemsView']).toBe('summary')
    expect(turns[4]!['itemsView']).toBe('full')
    expect(new Set(views(turns).slice(20))).toEqual(new Set(['summary']))
    expect(client.call.mock.calls.length).toBeLessThan(20)
  })

  it('reads an ordinary conversation in full', async () => {
    const turns = await readOlderTurns(host(Array(120).fill(2000)), 't', '0')
    expect(turns).toHaveLength(120)
    expect(new Set(views(turns))).toEqual(new Set(['full']))
  })

  it('passes other failures on and stops when paging does not advance', async () => {
    const failing = { call: vi.fn().mockRejectedValue(new CodexHostError('unreachable', 'x')) }
    await expect(readTurnPage(failing, 't', 5)).rejects.toMatchObject({ code: 'unreachable' })
    expect(failing.call).toHaveBeenCalledTimes(1)
    const looping = { call: vi.fn().mockResolvedValue({ data: [], nextCursor: 'a' }) }
    await expect(readOlderTurns(looping, 't', 'a')).rejects.toThrow('分页异常')
  })

  it('lets only a single-turn history page exceed 4 MB, in full or as a summary', async () => {
    const url = 'data:image/png;base64,' + 'A'.repeat(5_140_000)
    const turn = { id: 't0', items: [{ type: 'userMessage', content: [{ type: 'image', url }] }] }
    const fetchImpl = async () =>
      new Response(JSON.stringify({ result: { data: [turn], nextCursor: null } }))
    const client = new CodexHostClient({ origin: 'http://h', token: 'secret', fetchImpl })
    await expect(readTurnPage(client, 't', 5)).resolves.toMatchObject({ data: [{ id: 't0' }] })
    for (const itemsView of ['full', 'summary'])
      await expect(
        client.call('thread/turns/list', { limit: 1, itemsView }),
      ).resolves.toHaveProperty('data')
    await expect(client.call('thread/turns/list', { limit: 2 })).rejects.toBeInstanceOf(
      CodexHostTooLargeError,
    )
    await expect(client.call('thread/read', { limit: 1 })).rejects.toBeInstanceOf(
      CodexHostTooLargeError,
    )
  })

  it('reports an answer over 4 MB as too large, but accepts such a snapshot', async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ result: { big: 'x'.repeat(5 * 1024 * 1024) } }))
    const client = new CodexHostClient({ origin: 'http://h', token: 'secret', fetchImpl })
    await expect(client.call('thread/turns/list')).rejects.toBeInstanceOf(CodexHostTooLargeError)
    await expect(client.snapshot('t')).resolves.toHaveProperty('big')
  })
})
