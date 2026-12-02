import { describe, expect, it } from 'vitest'
import { affairTitle, parseOwnerConversation } from './owner-workbench'

describe('Owner in the workbench', () => {
  it('reads the affair and session from an Owner conversation id', () => {
    const id = '2c1e7f4a-1111-4222-8333-444455556666'
    expect(parseOwnerConversation('owner-' + id + '-main')).toEqual({ affairId: id, mode: 'main' })
    expect(parseOwnerConversation('owner-' + id + '-chat')).toEqual({ affairId: id, mode: 'chat' })
    expect(parseOwnerConversation('owner-' + id + '-b')).toEqual({ affairId: id, mode: 'b' })
    expect(parseOwnerConversation('conv-123')).toBeNull()
    expect(parseOwnerConversation('owner-' + id + '-B')).toBeNull()
    expect(parseOwnerConversation(null)).toBeNull()
  })
  it('shortens a title copied from the goal to its first clause', () => {
    const goal = '帮我调研开源芯片项目，重点看 RISC-V 核心和流片记录'
    expect(affairTitle({ title: goal.slice(0, 60), goal })).toBe('帮我调研开源芯片项目')
    expect(affairTitle({ title: '芯片调研', goal })).toBe('芯片调研')
  })
})
