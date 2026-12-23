import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BuiltinAgentSkillRegistry } from './agent-skill-registry'

describe('BuiltinAgentSkillRegistry', () => {
  it('installs only known versioned skills and ignores changed copies on reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'skill-install-'))
    try {
      const registry = BuiltinAgentSkillRegistry.isolated()
      await registry.load(dir)
      const ref = { skillId: 'paper-reader', version: 1 }
      expect(registry.resolve(ref)).toBeNull()
      await expect(registry.install('../unknown')).rejects.toThrow()
      await registry.install(ref.skillId)
      const restored = BuiltinAgentSkillRegistry.isolated()
      await restored.load(dir)
      expect(restored.resolveRequired(ref).markdown).toContain('论文精读')
      await writeFile(join(dir, 'paper-reader@1', 'SKILL.md'), 'not the installed package')
      await restored.load(dir)
      expect(restored.resolve(ref)).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('owns the built-in Skill catalog used by roles and Composer', () => {
    const registry = new BuiltinAgentSkillRegistry()

    expect(registry.list()).toEqual([
      expect.objectContaining({
        skillId: 'grill-me',
        version: 1,
        source: 'builtin',
        available: true,
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ])
    expect(registry.resolve({ skillId: 'grill-me', version: 1 })).toMatchObject({
      label: '方案拷问',
      markdown: expect.stringContaining('## Workflow'),
    })
    expect(registry.resolve({ skillId: 'missing', version: 1 })).toBeNull()
    expect(() => registry.resolveRequired({ skillId: 'missing', version: 1 })).toThrow(
      'Skill 不可用',
    )
    expect(
      registry.resolveMany([
        { skillId: 'grill-me', version: 1 },
        { skillId: 'grill-me', version: 1 },
      ]),
    ).toHaveLength(1)
  })
})
