import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { WECHAT_PAGE_SIZE } from '../../shared/wechat-inbox'
import { parseInboxOutput, queryArgs } from './inbox-output'

describe('read-only wx query boundary', () => {
  const handle = randomUUID()
  it('keeps stable IDs as single arguments and bounds pages', () => {
    const id = '123@chatroom'
    expect(queryArgs({ action: 'history', id, handle, offset: 100 })).toEqual([
      'history',
      id,
      '--limit',
      String(WECHAT_PAGE_SIZE + 1),
      '--offset',
      '100',
      '--json',
    ])
    expect(queryArgs({ action: 'members', id, handle })).toEqual(['members', id, '--json'])
    for (const action of ['sessions', 'contacts'] as const)
      expect(queryArgs({ action, handle })).toEqual([
        action,
        '--limit',
        expect.stringMatching(/^\d+$/),
        '--json',
      ])
  })
  it('does not pass a mismatched history or source details into the workbench', () => {
    expect(
      parseInboxOutput(
        { action: 'history', handle, id: 'a', offset: 0 },
        { username: 'b', messages: [] },
      ),
    ).toMatchObject({ kind: 'error' })
    const value = parseInboxOutput(
      { action: 'sessions', handle },
      { sessions: [], meta: { unknown_shards: ['private-path'] } },
    )
    expect(value).toMatchObject({ kind: 'sessions', warning: expect.stringMatching(/不完整/) })
    expect(JSON.stringify(value)).not.toContain('private-path')
  })
  it('distinguishes an empty list from a broken response', () => {
    const q = { action: 'contacts', handle } as const
    expect(parseInboxOutput(q, [])).toMatchObject({ kind: 'contacts', rows: [] })
    expect(() => parseInboxOutput(q, {})).toThrow()
  })
})
