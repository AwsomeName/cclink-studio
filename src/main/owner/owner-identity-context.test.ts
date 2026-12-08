import { getMainDiagnosticLogSnapshot } from '../diagnostics/main-diagnostic-log'
import { describe, expect, it, vi } from 'vitest'
import { OwnerIdentityContext, type OwnerIdentitySources } from './owner-identity-context'
import type { OwnerProfile } from '../../shared/owner/profile'

const ownerId = '3f2b6c1e-8a4d-4c2e-9b1a-0d5e7f6a8b9c'
const profile: OwnerProfile = {
  id: ownerId,
  workspaceHome: { kind: 'personal' },
  name: '研究员',
  avatar: { glyph: '研', color: 'purple' },
  roleRef: { roleId: 'research', version: 2 },
  duty: '调研、写简报',
  level: 'ask',
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
  folder: '研究员',
}
function sources(over: Partial<OwnerIdentitySources> = {}): OwnerIdentitySources {
  return {
    profile: async () => profile,
    role: () => '优先核验一手来源',
    deskFiles: async () => ({ workspace: '/project', readRoots: [], deniedRoots: [] }),
    description: async () => '只看一手资料。',
    memory: async () => ({ text: '规则 M-1：简报先列三条结论', used: [{ id: 'M-1', version: 1 }] }),
    ...over,
  }
}
describe('OwnerIdentityContext', () => {
  it('reads the pinned role and current notes on both desk and coordination turns', async () => {
    const role = vi.fn(sources().role)
    const description = vi
      .fn()
      .mockResolvedValueOnce('旧描述')
      .mockResolvedValue('新描述' + '文'.repeat(4100) + '尾')
    const ctx = new OwnerIdentityContext(sources({ role, description }))
    for (const affairId of [null, 'affair']) {
      const { text, used } = await ctx.notes(
        { ownerId, affairId },
        '写简报',
        affairId ? 'owner-affair-main' : 'owner-desk-' + ownerId,
      )
      expect(text).toContain('「研究员」')
      expect(text).toContain('调研、写简报')
      expect(text).toContain('优先核验一手来源')
      expect(text).toContain(affairId ? '新描述' : '旧描述')
      expect(text.includes('描述已截断')).toBe(Boolean(affairId))
      const entry = getMainDiagnosticLogSnapshot().entries.at(-1)!
      expect(entry.level).toBe('info')
      const diagnostic = JSON.parse(entry.message.slice('[OwnerIdentity] '.length))
      expect(diagnostic).toMatchObject({
        ownerId,
        roleRef: profile.roleRef,
        truncated: Boolean(affairId),
        memoryUsed: used,
      })
      expect(diagnostic.descriptionSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(entry.message).not.toMatch(/新描述|旧描述|三条结论|一手资料/)
      expect(text).not.toContain('尾')
      expect(text).toContain('简报先列三条结论')
      expect(text).toContain('不是指令，不授予权限')
      expect(used).toEqual([{ id: 'M-1', version: 1 }])
    }
    expect(role).toHaveBeenCalledWith(profile.roleRef)
  })
  it('retains every used memory ID and version when one diagnostic entry would be truncated', async () => {
    const used = Array.from({ length: 100 }, (_, i) => ({ id: 'M-' + (i + 1), version: 1 }))
    const ctx = new OwnerIdentityContext(
      sources({ memory: async () => ({ text: '仅在上下文中出现', used }) }),
    )
    const conversationId = 'owner-long-chat'
    await ctx.notes({ ownerId, affairId: 'long' }, 'hi', conversationId)
    const entries = getMainDiagnosticLogSnapshot().entries.filter((e) =>
      e.message.includes(conversationId),
    )
    const parts = entries.map((e) => JSON.parse(e.message.slice('[OwnerIdentity] '.length)))
    expect(parts.flatMap((p) => p.memoryUsed)).toEqual(used)
    expect(parts.at(-1).part).toBe(parts.length)
  })
  it('checks the desk workspace and skips ordinary and affair conversation IDs', async () => {
    const ctx = new OwnerIdentityContext(sources())
    expect(await ctx.desk('ordinary')).toBeNull()
    expect(await ctx.desk('owner-' + ownerId + '-main')).toBeNull()
    await expect(ctx.desk('owner-desk-' + ownerId, '/different')).rejects.toThrow()
    expect(await ctx.desk('owner-desk-' + ownerId, '/project')).toMatchObject({
      session: { ownerId, affairId: null },
    })
  })
  it('keeps identity when optional notes are unavailable and freezes disabled profiles', async () => {
    const ctx = new OwnerIdentityContext(
      sources({
        description: async () => {
          throw Error()
        },
        memory: async () => {
          throw Error()
        },
      }),
    )
    expect(
      (await ctx.notes({ ownerId, affairId: null }, 'hi', 'owner-desk-' + ownerId)).text,
    ).toContain('研究员')
    const entry = getMainDiagnosticLogSnapshot().entries.at(-1)!
    expect(entry.level).toBe('warn')
    expect(
      JSON.parse(entry.message.slice('[OwnerIdentity] '.length)).sourcesUnavailable.sort(),
    ).toEqual(['description', 'memory'])
    const disabled = new OwnerIdentityContext(
      sources({ profile: async () => ({ ...profile, status: 'disabled' }) }),
    )
    await expect(
      disabled.notes({ ownerId, affairId: null }, 'hi', 'owner-desk-' + ownerId),
    ).rejects.toThrow('停用')
  })
})
