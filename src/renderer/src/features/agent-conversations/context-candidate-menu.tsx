import { Fragment, type RefObject } from 'react'
import type { AgentMountedResourceKind } from '../../types'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import {
  IconFile,
  IconFolder,
  IconGlobe,
  IconMobile,
  IconDatabase,
  IconSearch,
  IconSparkle,
  IconTerminal,
} from '../../components/common/Icons'
import {
  SLASH_CANDIDATE_GROUP_LABELS,
  slashCandidateGroup,
  type AgentResourceCandidate,
  type AgentSkillCandidate,
  type AgentSlashCandidate,
} from './view-model'

export function ResourceCandidateMenu({
  candidates,
  selectedIndex = 0,
  onActiveIndexChange,
  onPick,
  anchorRef,
  onRequestClose,
}: {
  candidates: AgentResourceCandidate[]
  selectedIndex?: number
  onActiveIndexChange?: (index: number) => void
  onPick: (candidate: AgentResourceCandidate) => void
  anchorRef: RefObject<HTMLElement | null>
  onRequestClose: () => void
}): React.ReactElement {
  return (
    <FloatingSurface
      anchorRef={anchorRef}
      open
      placement="top-start"
      gap={6}
      matchAnchorWidth
      className="agent-resource-menu"
      role="listbox"
      style={{ maxHeight: 'min(188px, calc(100vh - 16px))' }}
      onRequestClose={onRequestClose}
    >
      {candidates.length === 0 ? (
        <div className="agent-resource-menu-empty">
          <IconSearch size={13} />
          没有匹配资源
        </div>
      ) : (
        candidates.map((candidate, index) => (
          <button
            key={candidate.id}
            className={`agent-resource-menu-row${index === selectedIndex ? ' selected' : ''}`}
            role="option"
            aria-selected={index === selectedIndex}
            onMouseEnter={() => onActiveIndexChange?.(index)}
            onMouseDown={(event) => {
              event.preventDefault()
              onPick(candidate)
            }}
            title={candidate.detail}
          >
            {resourceMenuIcon(candidate.kind)}
            <span>{candidate.label}</span>
            <em>{resourceSourceLabel(candidate)}</em>
          </button>
        ))
      )}
    </FloatingSurface>
  )
}

export function SlashCandidateMenu({
  candidates,
  selectedIndex = 0,
  onActiveIndexChange,
  onPick,
  anchorRef,
  onRequestClose,
}: {
  candidates: AgentSlashCandidate[]
  selectedIndex?: number
  onActiveIndexChange?: (index: number) => void
  onPick: (candidate: AgentSlashCandidate) => void
  anchorRef: RefObject<HTMLElement | null>
  onRequestClose: () => void
}): React.ReactElement {
  return (
    <FloatingSurface
      anchorRef={anchorRef}
      open
      placement="top-start"
      gap={6}
      matchAnchorWidth
      className="agent-resource-menu agent-skill-menu agent-slash-menu"
      role="listbox"
      aria-label="命令与 Skill"
      style={{ maxHeight: 'min(280px, calc(100vh - 16px))' }}
      onRequestClose={onRequestClose}
    >
      {candidates.length === 0 ? (
        <div className="agent-resource-menu-empty">
          <IconSearch size={13} />
          没有匹配的命令或 Skill
        </div>
      ) : (
        candidates.map((candidate, index) => {
          const group = slashCandidateGroup(candidate)
          const showHeading = index === 0 || slashCandidateGroup(candidates[index - 1]) !== group
          const label = candidate.kind === 'skill' ? candidate.skill.label : candidate.command.name
          const hint = candidate.kind === 'command' ? candidate.command.argumentHint : ''
          const description =
            candidate.kind === 'skill' ? candidate.skill.description : candidate.command.description
          return (
            <Fragment key={candidate.key}>
              {showHeading ? (
                <div className="agent-slash-menu-heading" role="presentation">
                  {SLASH_CANDIDATE_GROUP_LABELS[group]}
                </div>
              ) : null}
              <button
                className={`agent-resource-menu-row${index === selectedIndex ? ' selected' : ''}`}
                role="option"
                aria-selected={index === selectedIndex}
                onMouseEnter={() => onActiveIndexChange?.(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onPick(candidate)
                }}
                title={description}
              >
                {candidate.kind === 'skill' ? (
                  <IconSparkle size={13} />
                ) : (
                  <IconTerminal size={13} />
                )}
                <span>
                  /{label}
                  {hint ? <small>{hint}</small> : null}
                </span>
                <em>
                  {candidate.kind === 'skill' ? skillSourceLabel(candidate.skill) : description}
                </em>
              </button>
            </Fragment>
          )
        })
      )}
    </FloatingSurface>
  )
}

/** 只列 Skill 的旧入口（Workbench 对话视图仍在使用）。 */
export function SkillCandidateMenu({
  candidates,
  onPick,
  ...rest
}: {
  candidates: AgentSkillCandidate[]
  selectedIndex?: number
  onActiveIndexChange?: (index: number) => void
  onPick: (candidate: AgentSkillCandidate) => void
  anchorRef: RefObject<HTMLElement | null>
  onRequestClose: () => void
}): React.ReactElement {
  return (
    <SlashCandidateMenu
      {...rest}
      candidates={candidates.map((skill) => ({
        kind: 'skill' as const,
        key: `skill:${skill.skillId}@${skill.version}`,
        skill,
      }))}
      onPick={(candidate) => {
        if (candidate.kind === 'skill') onPick(candidate.skill)
      }}
    />
  )
}

function resourceMenuIcon(kind: AgentMountedResourceKind): React.ReactElement {
  switch (kind) {
    case 'browser':
      return <IconGlobe size={13} />
    case 'android':
      return <IconMobile size={13} />
    case 'terminal':
      return <IconTerminal size={13} />
    case 'data-source':
    case 'saved-query':
    case 'data-query':
    case 'data-record':
      return <IconDatabase size={13} />
    case 'file':
    case 'tab':
    case 'artifact':
      return <IconFile size={13} />
    case 'folder':
    case 'project':
      return <IconFolder size={13} />
    default:
      return <IconFile size={13} />
  }
}

function skillSourceLabel(candidate: AgentSkillCandidate): string {
  switch (candidate.source) {
    case 'builtin':
      return '内置'
    case 'workspace':
      return '项目'
    case 'user':
    default:
      return '用户 Skill'
  }
}

function resourceSourceLabel(candidate: AgentResourceCandidate): string {
  switch (candidate.source) {
    case 'workspace':
      return '当前项目'
    case 'selected-file':
      return '当前文件'
    case 'open-tab':
      return candidate.kind === 'browser' ? '浏览器 Tab' : '打开 Tab'
    case 'draft':
      return '草稿'
    case 'data-source':
      return candidate.kind === 'saved-query' ? 'Saved Query' : '数据源'
    default:
      return '资源'
  }
}
