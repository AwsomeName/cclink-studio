import type { ReactElement } from 'react'
import type { AgentMountedSkill } from '../../types'
import type { AgentSkillSummary } from '@shared/agent-skill'
import { IconClose, IconSparkle } from '../../components/common/Icons'

export function MountedSkillChip({
  skillRef,
  availableSkills,
  onRemove,
  folded,
}: {
  skillRef: AgentMountedSkill
  availableSkills: AgentSkillSummary[]
  onRemove: (skill: AgentMountedSkill) => void
  folded?: boolean
}): ReactElement {
  const skill = availableSkills.find(
    (candidate) => candidate.skillId === skillRef.skillId && candidate.version === skillRef.version,
  )
  const label = skill?.label ?? skillRef.skillId
  const title = skill?.description ?? `Skill 不可用: ${skillRef.skillId}@${skillRef.version}`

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
