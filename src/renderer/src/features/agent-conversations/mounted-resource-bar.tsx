import { useOwners } from '../owner/owner-store'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import type { AgentSkillSummary } from '@shared/agent-skill'
import type { AgentMountedResource, AgentMountedResourceKind, AgentMountedSkill } from '../../types'
import {
  IconClose,
  IconDatabase,
  IconFile,
  IconFolder,
  IconGlobe,
  IconMobile,
  IconRobot,
  IconTerminal,
} from '../../components/common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { operatedBrowserResourceId } from './tab-mounts'
import { MountedSkillChip } from './mounted-skill-strip'

export interface MountedResourceBarProps {
  resources: AgentMountedResource[]
  onRemove: (resourceId: string) => void
  onOpen?: (resource: AgentMountedResource) => void
  compact?: boolean
  skills?: AgentMountedSkill[]
  availableSkills?: AgentSkillSummary[]
  onRemoveSkill?: (skill: AgentMountedSkill) => void
  unavailableReason?: string
  onOpenResourceMenu?: () => void
}

/** Widths include the chip borders and the measured monospace +N for each digit count. */
export function computeVisibleChipCount({
  clusterWidth,
  atWidth,
  chipWidths,
  overflowWidths,
  gap,
}: {
  clusterWidth: number
  atWidth: number
  chipWidths: readonly number[]
  overflowWidths: readonly number[]
  gap: number
}): number {
  let used = atWidth
  let visible = 0
  for (const [index, chipWidth] of chipWidths.entries()) {
    used += gap + chipWidth
    if (used > clusterWidth) break
    const remaining = chipWidths.length - index - 1
    const reserve = remaining ? gap + overflowWidths[String(remaining).length - 1]! : 0
    if (used + reserve <= clusterWidth) visible = index + 1
  }
  return visible
}

interface ChipLayout {
  visible: number
  expanded: boolean
}

export function measuredChipLayout(
  previous: ChipLayout,
  visible: number,
  total: number,
): ChipLayout {
  const expanded = previous.expanded && visible < total
  return previous.visible === visible && previous.expanded === expanded
    ? previous
    : { visible, expanded }
}

export function isResourceClusterEscape(event: KeyboardEvent<HTMLDivElement>): boolean {
  const cluster = event.currentTarget
  return (
    event.key === 'Escape' &&
    !event.nativeEvent.isComposing &&
    !event.defaultPrevented &&
    cluster.contains(cluster.ownerDocument.activeElement) &&
    !cluster.closest('[hidden], [inert]')
  )
}

export function MountedResourceBar({
  resources: mounted,
  onRemove,
  onOpen,
  compact = false,
  skills = [],
  availableSkills = [],
  onRemoveSkill,
  unavailableReason,
  onOpenResourceMenu,
}: MountedResourceBarProps): ReactElement {
  const affairs = useOwners((s) =>
    mounted.some((item) => item.kind === 'owner-affair') ? s.items : null,
  )
  const resources = affairs
    ? mounted.map((item) => {
        if (item.kind !== 'owner-affair') return item
        const affair = affairs.find((a) => a.id === item.ref.affairId)
        return { ...item, label: '交办：' + (affair?.title ?? item.ref.affairId) }
      })
    : mounted
  const tabs = useTabStore((state) => state.tabs)
  const pageCount = mounted.filter((item) => item.kind === 'browser' && item.ref.tabId).length
  const operatedId =
    pageCount > 1 ? operatedBrowserResourceId(mounted, new Set(tabs.map((tab) => tab.id))) : null
  if (!compact) {
    return (
      <div className="agent-resource-bar" title="当前会话已挂载资源">
        <div className="agent-resource-bar-label">资源</div>
        <div className="agent-resource-list">
          {resources.length === 0 ? (
            <span className="agent-resource-empty">
              {unavailableReason ?? '输入 @ 挂载文件、Tab 或任务资源'}
            </span>
          ) : (
            resources.map((resource) => (
              <span
                key={resource.id}
                className={`agent-resource-chip${resource.kind === 'file-range' ? ' transient' : ''}`}
                data-kind={resource.kind}
                title={resource.detail}
                onClick={() => onOpen?.(resource)}
              >
                {resourceIcon(resource.kind, false)}
                <span className="agent-resource-chip-main">@ {resource.label}</span>
                {resource.kind === 'terminal' && resource.ref.selectedText === undefined ? (
                  <span className="agent-resource-range-badge">
                    {formatCompactResourceChip(resource).rangeBadge}
                  </span>
                ) : null}
                {resource.id === operatedId ? <OperatedPageTag /> : null}
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    onRemove(resource.id)
                  }}
                  title="移除资源"
                >
                  <IconClose size={10} />
                </button>
              </span>
            ))
          )}
        </div>
      </div>
    )
  }

  return (
    <CompactResourceSkillCluster
      resources={resources}
      operatedId={operatedId}
      unavailableReason={unavailableReason}
      onRemove={onRemove}
      onOpen={onOpen}
      skills={skills}
      availableSkills={availableSkills}
      onRemoveSkill={onRemoveSkill}
      onOpenResourceMenu={onOpenResourceMenu}
    />
  )
}

function CompactResourceSkillCluster({
  resources,
  unavailableReason,
  operatedId,
  onRemove,
  onOpen,
  skills,
  availableSkills,
  onRemoveSkill,
  onOpenResourceMenu,
}: Required<Pick<MountedResourceBarProps, 'resources' | 'onRemove'>> & {
  operatedId: string | null
  onOpen?: (resource: AgentMountedResource) => void
  skills: AgentMountedSkill[]
  availableSkills: AgentSkillSummary[]
  onRemoveSkill?: (skill: AgentMountedSkill) => void
  unavailableReason?: string
  onOpenResourceMenu?: () => void
}): ReactElement {
  const total = resources.length + skills.length
  const [{ visible: visibleCount, expanded }, setLayout] = useState({
    visible: 0,
    expanded: false,
  })
  const clusterRef = useRef<HTMLDivElement>(null)
  const atBtnRef = useRef<HTMLButtonElement>(null)
  const overflowBtnRef = useRef<HTMLButtonElement>(null)

  // Folded chips remain measurable outside the flex flow. Reflow never needs a
  // provisional "everything fits" render, even when adding items while expanded.
  useLayoutEffect(() => {
    const cluster = clusterRef.current
    if (!cluster) return
    const chips = Array.from(cluster.querySelectorAll<HTMLElement>('[data-slot-chip]'))
    const probes = Array.from(
      cluster.querySelectorAll<HTMLElement>('.agent-resource-overflow-probe'),
    )
    const atButton = atBtnRef.current
    const measure = (): void => {
      if (!cluster.clientWidth) return // Hidden chat. Keep the last valid layout.
      const count = computeVisibleChipCount({
        clusterWidth: cluster.getBoundingClientRect().width,
        atWidth: atButton?.getBoundingClientRect().width ?? 0,
        chipWidths: chips.map((chip) => chip.getBoundingClientRect().width),
        overflowWidths: probes.map((probe) => probe.getBoundingClientRect().width),
        gap: parseFloat(getComputedStyle(cluster).columnGap),
      })
      setLayout((previous) => measuredChipLayout(previous, count, chips.length))
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const element of [cluster, ...chips, ...probes]) observer.observe(element)
    if (atButton) observer.observe(atButton)
    return () => observer.disconnect()
  }, [resources, skills, availableSkills])

  if (total === 0) {
    return (
      <div className="agent-resource-cluster is-empty" ref={clusterRef}>
        <button
          type="button"
          className="agent-resource-empty-trigger"
          title={unavailableReason ?? '输入 @ 或点击此处挂载文件、Tab 或任务资源'}
          onClick={onOpenResourceMenu}
        >
          {!unavailableReason && (
            <span className="agent-resource-at-glyph" aria-hidden="true">
              @
            </span>
          )}
          <span className="agent-resource-empty-text">
            {unavailableReason ?? '挂载文件、Tab 或任务资源'}
          </span>
        </button>
      </div>
    )
  }

  const hiddenCount = Math.max(0, total - visibleCount)

  return (
    <div
      ref={clusterRef}
      className={`agent-resource-cluster${expanded ? ' expanded' : ''}`}
      onKeyDown={(event) => {
        if (!expanded || !isResourceClusterEscape(event)) return
        event.preventDefault()
        event.stopPropagation()
        setLayout((current) => ({ ...current, expanded: false }))
        overflowBtnRef.current?.focus()
      }}
    >
      <button
        ref={atBtnRef}
        type="button"
        className="agent-resource-at-btn"
        title="添加资源（@）"
        aria-label="添加资源"
        onClick={onOpenResourceMenu}
      >
        @
      </button>
      {resources.map((resource, index) => {
        const formatted = formatCompactResourceChip(resource)
        return (
          <span
            key={resource.id}
            data-slot-chip=""
            data-folded={!expanded && index >= visibleCount ? true : undefined}
            data-kind={resource.kind}
            className={`agent-resource-chip${formatted.isTransientRange ? ' transient' : ''}`}
            title={formatted.title}
          >
            <button
              type="button"
              className="agent-resource-chip-open"
              title={formatted.title}
              onClick={() => onOpen?.(resource)}
            >
              {resourceIcon(resource.kind, true)}
              <span className="agent-resource-chip-name">{formatted.name}</span>
              {resource.id === operatedId ? <OperatedPageTag /> : null}
              {formatted.rangeBadge ? (
                <span className="agent-resource-range-badge">{formatted.rangeBadge}</span>
              ) : null}
              {formatted.isTransientRange ? (
                <span className="agent-resource-transient-tag">选区</span>
              ) : null}
            </button>
            <button
              type="button"
              className="agent-resource-chip-close"
              title="移除资源"
              aria-label={`移除 ${formatted.name}`}
              onClick={() => onRemove(resource.id)}
            >
              <IconClose size={10} />
            </button>
          </span>
        )
      })}
      {skills.map((skill, index) => (
        <MountedSkillChip
          key={`${skill.skillId}@${skill.version}`}
          compact
          folded={!expanded && resources.length + index >= visibleCount}
          skillRef={skill}
          availableSkills={availableSkills}
          onRemove={(item) => onRemoveSkill?.(item)}
        />
      ))}
      {Array.from({ length: String(total).length }, (_, digits) => (
        <span
          key={digits}
          aria-hidden="true"
          className="agent-resource-overflow-btn agent-resource-overflow-probe"
        >
          +{10 ** digits}
        </span>
      ))}
      {hiddenCount > 0 ? (
        <button
          ref={overflowBtnRef}
          type="button"
          className={`agent-resource-overflow-btn${expanded ? ' collapse-label' : ''}`}
          aria-expanded={expanded}
          title={
            expanded
              ? '收起已展开的资源与技能列表（Esc）'
              : `展开其余 ${hiddenCount} 个已挂载资源或技能`
          }
          onClick={() => setLayout((current) => ({ ...current, expanded: !current.expanded }))}
        >
          {expanded ? '收起' : `+${hiddenCount}`}
        </button>
      ) : null}
    </div>
  )
}

/** Shown only when several pages are mounted, so it is clear which one the Agent acts on. */
function OperatedPageTag(): ReactElement {
  return (
    <span className="agent-resource-range-badge" title="挂了多个网页，Agent 操作最后发送的这一个">
      操作此页
    </span>
  )
}

function formatCompactResourceChip(resource: AgentMountedResource): {
  name: string
  rangeBadge: string | null
  isTransientRange: boolean
  title: string
} {
  if (resource.kind === 'terminal' && resource.ref.selectedText === undefined) {
    return {
      name: resource.label,
      rangeBadge: resource.ref.terminalMount ? '只读' : '请重新挂载',
      isTransientRange: false,
      title: resource.detail || resource.label,
    }
  }
  if (resource.kind === 'file-range') {
    const { startLine, endLine } = resource.ref
    if (typeof startLine === 'number' && typeof endLine === 'number') {
      const suffix = `:L${startLine}-L${endLine}`
      const name = resource.label.endsWith(suffix)
        ? resource.label.slice(0, -suffix.length)
        : resource.label
      const rangeBadge = startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`
      return {
        name,
        rangeBadge,
        isTransientRange: true,
        title: `临时选区（仅本轮参考）：${resource.detail || resource.label}`,
      }
    }
    return {
      name: resource.label,
      rangeBadge: null,
      isTransientRange: true,
      title: `临时选区（仅本轮参考）：${resource.detail || resource.label}`,
    }
  }

  return {
    name: resource.label,
    rangeBadge: null,
    isTransientRange: false,
    title: resource.detail || resource.label,
  }
}

function resourceIcon(kind: AgentMountedResourceKind, compact: boolean): ReactElement {
  switch (kind) {
    case 'file':
    case 'file-range':
    case 'tab':
    case 'artifact':
      return <IconFile size={12} />
    case 'folder':
    case 'project':
      return <IconFolder size={12} />
    case 'browser':
      return <IconGlobe size={12} />
    case 'android':
      return <IconMobile size={12} />
    case 'terminal':
      return compact ? <IconTerminal size={12} /> : <IconRobot size={12} />
    case 'data-source':
    case 'saved-query':
    case 'data-query':
    case 'data-record':
      return <IconDatabase size={12} />
    default:
      return <IconFile size={12} />
  }
}
