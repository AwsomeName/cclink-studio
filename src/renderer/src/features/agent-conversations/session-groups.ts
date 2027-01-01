import { comparePinOrder, type useSessionMarks } from './session-pins'
import { sortedSessionRows } from './session-order'
import { sessionTimeMs } from './session-sidebar-primitives'

/**
 * How the sessions of one project relate, for every kind of project and every list (2026-12-25).
 *
 * 1. Handoffs first: a conversation that moved on to another AI stays one session, one row.
 * 2. Then delegation: tasks a session gave to other AIs hang below it. Because segments are merged
 *    before, a task stays with its session when that session changes its AI later.
 *
 * Only ids recorded by the owner of the sessions count. Nothing is guessed from titles or times.
 */

export type SessionBadge = '待确认' | '运行中' | '新完成' | null

export interface SessionRelation {
  /** Machine and project: an edge into another scope is ignored. */
  scope: string
  /** Runtime identity for handoffs, full display name and optional host for tooltips. */
  harness: string
  label: string
  harnessSource?: string
  handoff?: { sourceId: string; sourceHarness: string; createdAt: number }
  /** `client` names an external program that started the work without a parent session. */
  delegation?: { parentId?: string; client?: string }
  worktree?: string
  /** Last message the user sent here, when known. */
  lastUserAt?: number
}

/** Something wrong with a session that is neither running, waiting nor unread. */
export interface SessionIssue {
  kind: 'error' | 'disconnected'
  label: string
  detail?: string
}

export interface SessionNode {
  id: string
  title: string
  archived: boolean
  badge: SessionBadge
  active: boolean
  /** A workbench tab is independent of the side panel selection. */
  activeTab?: boolean
  sortedAt: number
  updatedAt: number
  independentAt?: number
  pinOrder?: number
  /** Absent where the backend records no relation: such a session is simply its own row. */
  relation?: SessionRelation
}

export interface LogicalSession<T extends SessionNode = SessionNode> {
  /** Id of the first segment: stays the same through later handoffs. */
  key: string
  /** The segment the conversation goes on in; what the row opens and names. */
  row: T
  /** Oldest first, ending with `row`. */
  segments: T[]
  archived: boolean
  badge: SessionBadge
  active: boolean
  sortedAt: number
  pinOrder?: number
  /** An earlier segment that still waits for the user or runs. */
  alert?: T
  /** The user went on in an earlier segment, or handed it off twice. */
  branch: boolean
  /** Actual delegation depth within this list, even when the view caps indentation. */
  depth: number
  /** Session that delegated this one, when it is in the same list. */
  parent?: LogicalSession<T>
  /** Explicitly displayed at the top level, never a passive orphan. */
  independent?: {
    at: number
    parent?: LogicalSession<T>
    blocked?: 'archived' | 'unlisted'
  }
  /** Delegated, but the parent is not in this list. */
  orphan?: { reason: 'archived' | 'unlisted' | 'client'; title?: string }
}

export interface SessionBranch<T extends SessionNode = SessionNode> {
  session: LogicalSession<T>
  /** L3 and deeper share the last visible level, ordered by pin and time. */
  children: LogicalSession<T>[]
  sortedAt: number
  pinOrder?: number
  /** A filter matched a descendant. */
  open?: boolean
}

export interface SessionGroup<T extends SessionNode = SessionNode> {
  root: LogicalSession<T>
  branches: SessionBranch<T>[]
  /** All descendants, deepest first so batch archiving never detaches a child. */
  children: LogicalSession<T>[]
  sortedAt: number
  pinOrder?: number
}

export interface SessionProjection<T extends SessionNode = SessionNode> {
  groups: SessionGroup<T>[]
  sessions: LogicalSession<T>[]
  /** The logical session a segment belongs to. */
  ownerOf: (id: string) => LogicalSession<T> | undefined
}

/** Whole seconds from the Host, and a turn that ends just as its reserved handoff starts. */
const RESUME_MARGIN_MS = 5_000

type Related = Pick<SessionNode, 'id' | 'relation'>

/** In a single-parent graph only the repeated suffix is cyclic. Keep incoming tails intact. */
function dropCycles<T>(
  items: Iterable<T>,
  parent: (item: T) => T | undefined,
  drop: (item: T) => void,
) {
  const checked = new Set<T>()
  for (const item of items) {
    if (checked.has(item)) continue
    const path = new Set<T>()
    let at: T | undefined = item
    while (at !== undefined && !checked.has(at) && !path.has(at)) {
      path.add(at)
      at = parent(at)
    }
    if (at !== undefined && path.has(at)) {
      let cyclic = false
      for (const member of path) {
        if (member === at) cyclic = true
        if (cyclic) drop(member)
      }
    }
    for (const member of path) checked.add(member)
  }
}

/** Verified predecessor of each segment. Edges that run in a circle are dropped altogether. */
function handoffSources<T extends Related>(nodes: readonly T[]): Map<string, T> {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const sources = new Map<string, T>()
  for (const node of nodes) {
    const edge = node.relation?.handoff
    const source = edge && byId.get(edge.sourceId)
    if (
      source?.relation &&
      source.id !== node.id &&
      source.relation.scope === node.relation!.scope &&
      source.relation.harness === edge!.sourceHarness
    )
      sources.set(node.id, source)
  }
  dropCycles(
    byId.keys(),
    (id) => sources.get(id)?.id,
    (id) => sources.delete(id),
  )
  return sources
}

/** The segments that led to `id`, oldest first and including it; other branches are left out. */
export function handoffLineage<T extends Related>(nodes: readonly T[], id: string | null): T[] {
  const sources = handoffSources(nodes)
  const line: T[] = []
  let at = nodes.find((node) => node.id === id)
  while (at) {
    line.unshift(at)
    at = sources.get(at.id)
  }
  return line
}

function mergeHandoffs<T extends SessionNode>(nodes: readonly T[]) {
  const sources = handoffSources(nodes)
  const next = new Map<string, T[]>()
  for (const node of nodes) {
    const source = sources.get(node.id)
    // An archived continuation does not take a session that is still open into the archive.
    if (source && (source.archived || !node.archived))
      next.set(source.id, [...(next.get(source.id) ?? []), node])
  }
  const handedOffAt = (node: T) => sessionTimeMs(node.relation?.handoff?.createdAt ?? 0)
  // Resolve a fork at its own source. A later handoff further down a sibling
  // branch must not steal that source's pin, alerts or archive actions.
  const preferred = new Map<string, T>()
  for (const [id, children] of next) {
    preferred.set(
      id,
      children.sort(
        (a, b) =>
          Number(a.archived) - Number(b.archived) ||
          handedOffAt(b) - handedOffAt(a) ||
          a.id.localeCompare(b.id),
      )[0]!,
    )
  }
  /** The user went back and sent another message here after the last handoff. */
  const resumed = (node: T) => {
    const last = handedOffAt(preferred.get(node.id)!)
    const { lastUserAt } = node.relation!
    return (
      !node.archived &&
      (lastUserAt
        ? sessionTimeMs(lastUserAt) > last
        : sessionTimeMs(node.updatedAt) > last + RESUME_MARGIN_MS)
    )
  }
  const ends = nodes.filter((node) => !next.has(node.id) || resumed(node))
  const own = new Set(ends.map((node) => node.id))
  const owners = new Map<string, LogicalSession<T>>()
  for (const row of ends) {
    const segments = [row]
    let source = sources.get(row.id)
    while (source && !own.has(source.id) && preferred.get(source.id) === segments[0]) {
      segments.unshift(source)
      source = sources.get(source.id)
    }
    const older = row.archived ? [] : segments.slice(0, -1).filter((node) => !node.archived)
    const alert =
      older.find((node) => node.badge === '待确认') ?? older.find((node) => node.badge === '运行中')
    const pins = segments.flatMap((node) => node.pinOrder || [])
    const session: LogicalSession<T> = {
      key: segments[0]!.id,
      depth: 0,
      row,
      segments,
      archived: row.archived,
      badge:
        alert && (alert.badge === '待确认' || row.badge !== '待确认') ? alert.badge : row.badge,
      active: segments.some((node) => node.active),
      sortedAt: Math.max(...segments.map((node) => sessionTimeMs(node.sortedAt))),
      pinOrder: pins.length ? Math.max(...pins) : undefined,
      alert,
      branch:
        next.has(row.id) ||
        (!!source &&
          (next.get(source.id)?.length ?? 0) > 1 &&
          preferred.get(source.id) !== segments[0]),
    }
    for (const node of segments) owners.set(node.id, session)
  }
  return owners
}

export function projectMarkedSessions<T extends SessionNode>(
  rows: readonly T[],
  marks: ReturnType<typeof useSessionMarks>,
) {
  // An archived segment can still supply the mark for a live handoff.
  return projectSessions<T>(
    rows.map((row) => ({
      ...row,
      pinOrder: row.archived ? 0 : marks.order(row),
      independentAt: marks.independentAt(row),
    })),
  )
}

/** One entry per conversation, with its delegated work below it. Archived rows group apart. */
export function projectSessions<T extends SessionNode>(nodes: readonly T[]): SessionProjection<T> {
  const owners = mergeHandoffs(nodes)
  const sessions = [...new Set(nodes.flatMap((node) => owners.get(node.id) ?? []))]
  for (const session of sessions) {
    const from = session.segments.find((node) => node.relation?.delegation)?.relation
    if (!from?.delegation) continue
    const { parentId, client } = from.delegation
    const candidate = parentId ? owners.get(parentId) : undefined
    const parent = candidate?.row.relation?.scope === from.scope ? candidate : undefined
    if (parent === session) continue
    const at = session.archived
      ? 0
      : Math.max(0, ...session.segments.map((node) => node.independentAt ?? 0))
    if (parentId && at) {
      session.independent = {
        at,
        parent,
        blocked: !parent ? 'unlisted' : parent.archived ? 'archived' : undefined,
      }
      continue
    }
    if (parent && parent.archived === session.archived) session.parent = parent
    else
      session.orphan = parent
        ? { reason: parent.archived ? 'archived' : 'unlisted', title: parent.row.title }
        : client
          ? { reason: 'client', title: client }
          : { reason: 'unlisted' }
  }
  dropCycles(
    sessions,
    (item) => item.parent,
    (item) => {
      item.parent = undefined
    },
  )
  const direct = new Map<LogicalSession<T>, LogicalSession<T>[]>()
  for (const session of sessions) {
    if (!session.parent) continue
    const siblings = direct.get(session.parent) ?? []
    siblings.push(session)
    direct.set(session.parent, siblings)
  }

  const makeBranch = (session: LogicalSession<T>) => {
    session.depth = 1
    const below: LogicalSession<T>[] = []
    let sortedAt = session.sortedAt
    let pinOrder = session.pinOrder
    // Walk the real tree iteratively. Only the view flattens the lower levels.
    const pending = [session]
    while (pending.length) {
      const parent = pending.pop()!
      for (const child of direct.get(parent) ?? []) {
        child.depth = parent.depth + 1
        sortedAt = Math.max(sortedAt, child.sortedAt)
        if (comparePinOrder(child.pinOrder, pinOrder) < 0) pinOrder = child.pinOrder
        below.push(child)
        pending.push(child)
      }
    }
    const children = sortedSessionRows(below.map((item) => ({ ...sortKeys(item), item }))).map(
      ({ item }) => item,
    )
    return { id: session.row.id, session, children, sortedAt, pinOrder }
  }
  const makeGroup = (root: LogicalSession<T>) => {
    const branches = sortedSessionRows((direct.get(root) ?? []).map(makeBranch))
    const children = branches
      .flatMap((branch) => [branch.session, ...branch.children])
      .sort((a, b) => b.depth - a.depth)
    const pinOrder = [root.pinOrder, branches[0]?.pinOrder].sort(comparePinOrder)[0]
    return { ...sortKeys(root), root, branches, children, pinOrder }
  }
  const roots = sessions.filter((session) => !session.parent).map(makeGroup)
  const groups = sortedSessionRows(roots).map(({ id: _, ...group }) => group)
  return { groups, sessions, ownerOf: (id) => owners.get(id) }
}

/** The projection is acyclic. Bound traversal by its recorded depth even for malformed input. */
export function sessionAncestors<T extends SessionNode>(session: LogicalSession<T>) {
  const ancestors: LogicalSession<T>[] = []
  for (let at = session.parent; at && ancestors.length < session.depth; at = at.parent)
    ancestors.push(at)
  return ancestors.reverse()
}

const sortKeys = ({ row, sortedAt, pinOrder }: LogicalSession) => ({
  id: row.id,
  sortedAt,
  pinOrder,
})

/**
 * Keeps a group when the session or any of its tasks matches. When tasks match, only those show
 * and `open` asks to show them; a parent-only match preserves the user's choice.
 */
export function filterSessionGroups<T extends SessionNode>(
  groups: readonly SessionGroup<T>[],
  matches: (session: LogicalSession<T>) => boolean,
): (SessionGroup<T> & { open: boolean })[] {
  return groups.flatMap<SessionGroup<T> & { open: boolean }>((group) => {
    const branches = group.branches.flatMap((branch) => {
      const children = branch.children.filter(matches)
      if (children.length) return [{ ...branch, children, open: true }]
      return matches(branch.session) ? [{ ...branch, open: false }] : []
    })
    if (!branches.length) return matches(group.root) ? [{ ...group, open: false }] : []
    const retained = new Set(branches.flatMap((branch) => [branch.session, ...branch.children]))
    const children = group.children.filter((child) => retained.has(child))
    return [{ ...group, branches, children, open: true }]
  })
}

export function countBadges(sessions: Iterable<{ badge: SessionBadge }>) {
  const counts = { 待确认: 0, 运行中: 0, 新完成: 0 }
  for (const { badge } of sessions) if (badge) counts[badge] += 1
  return counts
}

/** In session lists unread results belong only to their own row, including in tooltips. */
export function delegationSummary(
  children: readonly LogicalSession[],
  surface: 'list' | 'relation-strip' = 'list',
) {
  const counts = countBadges(children)
  const unread = surface === 'relation-strip' ? counts.新完成 : 0
  const [badge, text] = counts.待确认
    ? (['待确认', counts.待确认 + ' 待确认'] as const)
    : counts.运行中
      ? (['运行中', counts.运行中 + ' 运行中'] as const)
      : unread
        ? (['新完成', unread + ' 未读'] as const)
        : ([null, children.length + ' 派生'] as const)
  const detail = [
    '共 ' + children.length + ' 个派生子任务',
    counts.待确认 && counts.待确认 + ' 待确认',
    counts.运行中 && counts.运行中 + ' 运行中',
    unread && unread + ' 未读',
  ]
    .filter(Boolean)
    .join(' · ')
  return { badge, text, detail }
}

export function orphanText(orphan: NonNullable<LogicalSession['orphan']>): string {
  if (orphan.reason === 'client') return '由外部客户端 ' + orphan.title + ' 发起'
  if (orphan.reason === 'archived') return '派生自「' + orphan.title + '」（已归档）'
  return '派生自' + (orphan.title ? '「' + orphan.title + '」' : '另一个会话') + '（不在当前列表）'
}

export function independentText({
  parent,
  blocked,
}: NonNullable<LogicalSession['independent']>): string {
  if (!parent) return '已提级为独立会话（原父会话不在当前列表）'
  return (
    '已提级为独立会话（原派生自「' +
    parent.row.title +
    '」' +
    (blocked === 'archived' ? '，已归档' : '') +
    '）'
  )
}
