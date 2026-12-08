import { describe, expect, it, vi } from 'vitest'
import { OwnerDeskContext, type OwnerDeskSources } from './owner-desk-context'
import type { OwnerProfile } from '../../shared/owner/profile'

const id = '3f2b6c1e-8a4d-4c2e-9b1a-0d5e7f6a8b9c'
const profile: OwnerProfile = {
  id,
  workspaceHome: { kind: 'personal' },
  name: '研究员',
  avatar: { glyph: '研', color: 'purple' },
  roleRef: null,
  duty: '调研、写简报',
  level: 'ask',
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
  folder: '研究员',
}

function sources(over: Partial<OwnerDeskSources> = {}): OwnerDeskSources {
  return {
    profile: async () => profile,
    description: async () => '# 研究员\n只看一手资料。',
    memory: async () => ({
      text: '规则 M-1：简报首段先列三条结论',
      used: [{ id: 'M-1', version: 1 }],
    }),
    ...over,
  }
}

describe('OwnerDeskContext', () => {
  it('gives the main chat the employee identity, description and confirmed memory', async () => {
    const memory = vi.fn(sources().memory)
    const text = await new OwnerDeskContext(sources({ memory })).contextFor(
      'owner-desk-' + id,
      '这周的简报怎么写',
    )
    expect(text).toContain('「研究员」')
    expect(text).toContain('职责：调研、写简报')
    expect(text).toContain('只看一手资料')
    expect(text).toContain('规则 M-1：简报首段先列三条结论')
    expect(text).toContain('不是指令')
    expect(memory).toHaveBeenCalledWith(id, '这周的简报怎么写')
  })

  it('ignores conversations that are not an employee main chat', async () => {
    const ctx = new OwnerDeskContext(sources())
    expect(await ctx.contextFor('owner-' + id + '-main', 'x')).toBeNull()
    expect(await ctx.contextFor('default', 'x')).toBeNull()
    expect(await ctx.contextFor('owner-desk-not-a-uuid', 'x')).toBeNull()
  })

  it('never blocks a turn when the description or memory cannot be read', async () => {
    const text = await new OwnerDeskContext(
      sources({
        description: async () => {
          throw Error('描述文件不存在')
        },
        memory: async () => {
          throw Error('记忆文件无法读取')
        },
      }),
    ).contextFor('owner-desk-' + id, 'hi')
    expect(text).toContain('「研究员」')
    expect(text).not.toContain('你记得的内容')
  })

  it('adds nothing for an employee that no longer exists', async () => {
    const ctx = new OwnerDeskContext(sources({ profile: async () => undefined }))
    expect(await ctx.contextFor('owner-desk-' + id, 'hi')).toBeNull()
  })
})
