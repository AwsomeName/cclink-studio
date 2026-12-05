import { describe, expect, it } from 'vitest'
import { nextBotIdentity } from './bot-create'

describe('nextBotIdentity', () => {
  it('gives the first unused name with a matching avatar', () => {
    expect(nextBotIdentity([])).toEqual({ name: '小研', avatar: { glyph: '研', color: 'blue' } })
    expect(nextBotIdentity([{ name: '小研' }])).toEqual({
      name: '小文',
      avatar: { glyph: '文', color: 'amber' },
    })
  })

  it('numbers further Bots once the names run out, never reusing one', () => {
    const names = ['小研', '小文', '小禾', '小舟', '小星', '小安', '小橙', '小山', '小溪', '小鹿']
    const all = names.map((name) => ({ name }))
    expect(nextBotIdentity(all).name).toBe('Bot 1')
    expect(nextBotIdentity([...all, { name: 'Bot 1' }])).toMatchObject({
      name: 'Bot 2',
      avatar: { glyph: '2' },
    })
  })
})
