import type { ReactElement } from 'react'
import type { AgentMountedSkill } from '../../types'
import type { AgentSkillSummary } from '@shared/agent-skill'
import { IconClose, IconSparkle } from '../../components/common/Icons'

export function MountedSkillChip({
  skillRef,
  availableSkills,
  onRemove,
  compact = false,
  folded,
}: {
  skillRef: AgentMountedSkill
  availableSkills: AgentSkillSummary[]
  onRemove: (skill: AgentMountedSkill) => void
  compact?: boolean
  folded?: boolean
}): ReactElement {
  const skill = availableSkills.find(
    (candidate) => candidate.skillId === skillRef.skillId && candidate.version === skillRef.version,
  )
  const label = skill?.label ?? skillRef.skillId
  const title = skill?.description ?? `Skill 不可用: ${skillRef.skillId}@${skillRef.version}`

  if (compact) {
    return (
      <span
        data-slot-chip=""
        data-folded={folded || undefined}
        data-kind="skill"
        className={`agent-resource-chip agent-skill-chip${skill ? '' : ' unavailable'}`}
        title={title}
      >
        <span className="agent-skill-chip-main">
          <IconSparkle size={11} />
          <span className="agent-resource-chip-name">{label}</span>
        </span>
        <button
          type="button"
          className="agent-resource-chip-close"
          onClick={() => onRemove(skillRef)}
          title="移除 Skill"
          aria-label={`移除 ${label}`}
        >
          <IconClose size={10} />
        </button>
      </span>
    )
  }

  return (
    <span className={`agent-skill-chip${skill ? '' : ' unavailable'}`} title={title}>
      <IconSparkle size={11} />
      <span>/{label}</span>
      <button type="button" onClick={() => onRemove(skillRef)} title="移除 Skill">
        <IconClose size={10} />
      </button>
    </span>
  )
}

export function MountedSkillStrip({
  skills,
  availableSkills,
  onRemove,
}: {
  skills: AgentMountedSkill[]
  availableSkills: AgentSkillSummary[]
  onRemove: (skill: AgentMountedSkill) => void
}): ReactElement | null {
  if (skills.length === 0) return null

  return (
    <div className="agent-skill-strip" title="当前会话已挂载 Skill">
      <span className="agent-skill-strip-label">技能</span>
      <div className="agent-skill-list">
        {skills.map((skillRef) => (
          <MountedSkillChip
            key={`${skillRef.skillId}@${skillRef.version}`}
            skillRef={skillRef}
            availableSkills={availableSkills}
            onRemove={onRemove}
          />
        ))}
      </div>
    </div>
  )
}
