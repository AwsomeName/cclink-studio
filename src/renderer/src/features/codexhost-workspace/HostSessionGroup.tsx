import { useState, type ReactNode } from 'react'
import { CODEXHOST_HARNESS_LABEL, type CodexHostSessionSummary } from '@shared/codexhost-session'
import { IconChevronDown, IconChevronRight } from '../../components/common/Icons'
import './host-session-group.css'

type Segment = {
  id: string
  session?: CodexHostSessionSummary
  active: boolean
  badge?: string | null
}

/** Group only after search, visibility, archive and pin ordering. Neither a
 * missing ancestor nor a cycle can pull another row into the current list. */
export function groupSegments<T extends Segment>(rows: T[]) {
  const listed = new Map(rows.map((row) => [row.id, row]))
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const seen = new Set<string>()
    let root = row
    while (root.session?.handoff) {
      const parent = listed.get(root.session.handoff.sourceId)
      if (
        !parent?.session ||
        parent.session.archivedAt ||
        root.session.archivedAt ||
        parent.session.machineId !== root.session.machineId ||
        parent.session.workspacePath !== root.session.workspacePath ||
        parent.session.harness !== root.session.handoff.sourceHarness
      )
        break
      if (seen.has(parent.id)) {
        root = row
        break
      }
      seen.add(root.id)
      root = parent
    }
    const group = groups.get(root.id) ?? []
    group.push(row)
    groups.set(root.id, group)
  }
  return Array.from(groups, ([id, members]) => {
    const stamp = (row: T) => row.session?.handoff?.createdAt ?? 0
    members.sort((a, b) => stamp(a) - stamp(b))
    return { id, members, latest: members[members.length - 1]! }
  })
}

export function HostSessionGroup<T extends Segment>({
  members,
  latest,
  render,
}: {
  members: T[]
  latest: T
  render: (item: T, title?: string) => ReactNode
}) {
  const [expanded, setExpanded] = useState<boolean>()
  if (members.length === 1) return <>{render(latest)}</>
  const shown = expanded ?? members.some((row) => row.active || !!row.badge)
  const Icon = shown ? IconChevronDown : IconChevronRight
  const label = (row: T) => CODEXHOST_HARNESS_LABEL[row.session!.harness] ?? row.session!.harness
  return (
    <div className="chs-group">
      <div className="chs-group-heading">
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => setExpanded(!shown)}
          title={shown ? '收起交接记录' : '展开交接记录'}
        >
          <Icon size={12} />
          {members.length} 段
        </button>
        <div>{render(latest)}</div>
      </div>
      {shown &&
        members.map((row, index) => {
          const from = members.findIndex((r) => r.id === row.session?.handoff?.sourceId)
          return (
            <div className="chs-segment" key={row.id}>
              {render(
                row,
                '段 ' + (index + 1) + ' · ' + label(row) + (from >= 0 ? ' ← 段 ' + (from + 1) : ''),
              )}
            </div>
          )
        })}
    </div>
  )
}
