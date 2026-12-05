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

describe('createBotNow', () => {
  it('says to set up 我的空间 instead of showing the raw IPC error', async () => {
    const { createBotNow, NEEDS_MY_SPACE } = await import('./bot-create')
    const { useOwnerProfiles } = await import('./owner-profiles-store')
    useOwnerProfiles.setState({ loaded: true, items: [] })
    const fail = (message: string) => {
      ;(globalThis as { window?: unknown }).window = {
        cclinkStudio: { ownerProfiles: { create: () => Promise.reject(new Error(message)) } },
      }
    }
    fail("Error invoking remote method 'owner-profile:create': Error: 请先设置个人空间目录")
    await expect(createBotNow()).rejects.toThrow(NEEDS_MY_SPACE)
    fail("Error invoking remote method 'owner-profile:create': Error: 磁盘已满")
    await expect(createBotNow()).rejects.toThrow(/^磁盘已满$/)
  })
})
