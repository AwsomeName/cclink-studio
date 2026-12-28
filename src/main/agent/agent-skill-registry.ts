import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { skillCatalog } from '../../shared/skills/catalog'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import type { AgentSkillRef } from '../../shared/agent-skill'
import type { AgentSkillSummary } from '../../shared/agent-skill'
import grillMeSkillSource from './skills/grill-me/SKILL.md?raw'

const MAX_BUILTIN_SKILL_LENGTH = 32 * 1024

function normalizeBuiltinSkill(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n').trim()
  if (!normalized) throw new Error('内置 Skill 内容不能为空')
  if (normalized.length > MAX_BUILTIN_SKILL_LENGTH) {
    throw new Error(`内置 Skill 内容不能超过 ${MAX_BUILTIN_SKILL_LENGTH} 个字符`)
  }
  return normalized
}

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

export interface BuiltinAgentSkill extends AgentSkillSummary {
  markdown: string
}

const grillMeMarkdown = normalizeBuiltinSkill(grillMeSkillSource)

const BUILTIN_AGENT_SKILLS: readonly BuiltinAgentSkill[] = [
  {
    skillId: 'grill-me',
    version: 1,
    name: 'grill-me',
    label: '方案拷问',
    description: '用 /grilling 风格检查假设、完成度、边界条件、失败路径和下一步。',
    source: 'builtin',
    available: true,
    contentHash: hashContent(grillMeMarkdown),
    markdown: grillMeMarkdown,
  },
]

export function listBuiltinAgentSkills(): AgentSkillSummary[] {
  return BUILTIN_AGENT_SKILLS.map(({ markdown: _markdown, ...skill }) => ({ ...skill }))
}

function createCatalog() {
  return new Map<string, BuiltinAgentSkill>(
    BUILTIN_AGENT_SKILLS.map((skill) => [skill.skillId + '@' + skill.version, skill]),
  )
}

// Studio 的一个主进程对应一个 userData。设置与所有 Agent Bridge 共享该目录的安装状态。
const studioSkills = createCatalog()

export class BuiltinAgentSkillRegistry {
  private directory?: string
  constructor(private readonly skills = studioSkills) {}

  static isolated() {
    return new BuiltinAgentSkillRegistry(createCatalog())
  }

  private package(skillId: string): BuiltinAgentSkill {
    const entry = skillCatalog.find((item) => item.skillId === skillId)
    if (!entry) throw Error('未知的 Skill')
    const { version, label, description } = entry
    const markdown = normalizeBuiltinSkill(entry.markdown)
    return {
      skillId,
      version,
      label,
      name: skillId,
      description,
      markdown,
      source: 'builtin',
      available: true,
      contentHash: hashContent(markdown),
    }
  }

  // 只识别本版本随附的包。磁盘中的内容永远不作为可执行指令载入。
  async load(directory: string) {
    this.directory = directory
    for (const entry of skillCatalog) {
      const skill = this.package(entry.skillId)
      const key = skill.skillId + '@' + skill.version
      const path = join(directory, key, 'SKILL.md')
      const saved = await readFile(path, 'utf8').catch(() => null)
      if (saved === skill.markdown) this.skills.set(key, skill)
      else this.skills.delete(key)
    }
  }

  async install(skillId: string) {
    if (!this.directory) throw Error('本地技能目录未就绪')
    const skill = this.package(skillId)
    const key = skill.skillId + '@' + skill.version
    const dir = join(this.directory, key)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const temp = join(dir, randomUUID() + '.tmp')
    await writeFile(temp, skill.markdown, { mode: 0o600, flag: 'wx' })
    await rename(temp, join(dir, 'SKILL.md'))
    this.skills.set(key, skill)
    return this.list()
  }

  list(): AgentSkillSummary[] {
    return Array.from(this.skills.values(), ({ markdown: _markdown, ...summary }) => summary)
  }

  resolve(ref: AgentSkillRef): BuiltinAgentSkill | null {
    return this.skills.get(`${ref.skillId}@${ref.version}`) ?? null
  }

  resolveRequired(ref: AgentSkillRef): BuiltinAgentSkill {
    const skill = this.resolve(ref)
    if (!skill || !skill.available) {
      throw new Error(`Agent Skill 不可用: ${ref.skillId}@${ref.version}`)
    }
    return skill
  }

  resolveMany(refs: AgentSkillRef[]): BuiltinAgentSkill[] {
    const seen = new Set<string>()
    return refs
      .map((ref) => this.resolveRequired(ref))
      .filter((skill) => {
        const key = `${skill.skillId}@${skill.version}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
  }
}
