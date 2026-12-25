import { comparePinOrder } from './session-pins'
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
  /** Id of the AI that runs the session, and its short name for a tag. */
  harness: string
  label: string
  handoff?: { sourceId: string; sourceHarness: string; createdAt: number }
  /** `client` names an external program that started the work without a parent session. */
  delegation?: { parentId?: string; client?: string }
  worktree?: string
  /** Last message the user sent here, when known. */
  lastUserAt?: number
}

export interface SessionNode {
  id: string
  title: string
  archived: boolean
  badge: SessionBadge
  active: boolean
  sortedAt: number
  updatedAt: number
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
  /** Session that delegated this one, when it is in the same list. */
  parent?: LogicalSession<T>
  /** Delegated, but the parent is not in this list. */
  orphan?: { reason: 'archived' | 'unlisted' | 'client'; title?: string }
}

export interface SessionGroup<T extends SessionNode = SessionNode> {
  root: LogicalSession<T>
  /** Every session delegated below `root`, however deep: the list indents only once. */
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
  const checked = new Set<string>()
  for (const { id } of nodes) {
    const path = new Set<string>()
    let at: string | undefined = id
    while (at && !path.has(at) && !checked.has(at)) {
      path.add(at)
      at = sources.get(at)?.id
    }
    if (at && path.has(at)) for (const member of path) sources.delete(member)
    for (const member of path) checked.add(member)
  }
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
  const handedOffAt = (node: T) => node.relation?.handoff?.createdAt ?? 0
  /** The user went back and sent another message here after the last handoff. */
  const resumed = (node: T) => {
    const last = Math.max(...(next.get(node.id) ?? []).map(handedOffAt))
    const { lastUserAt } = node.relation!
    return (
      !node.archived &&
      (lastUserAt
        ? sessionTimeMs(lastUserAt) > sessionTimeMs(last)
        : sessionTimeMs(node.updatedAt) > sessionTimeMs(last) + RESUME_MARGIN_MS)
    )
  }
  const ends = nodes
    .filter((node) => !next.has(node.id) || resumed(node))
    // Shared history belongs to the open branch that was handed off last.
    .sort((a, b) => Number(a.archived) - Number(b.archived) || handedOffAt(b) - handedOffAt(a))
  const own = new Set(ends.map((node) => node.id))
  const owners = new Map<string, LogicalSession<T>>()
  for (const row of ends) {
    const segments = [row]
    let source = sources.get(row.id)
    while (source && !own.has(source.id) && !owners.has(source.id)) {
      segments.unshift(source)
      source = sources.get(source.id)
    }
    const older = row.archived ? [] : segments.slice(0, -1).filter((node) => !node.archived)
    const alert =
      older.find((node) => node.badge === '待确认') ?? older.find((node) => node.badge === '运行中')
    const pins = segments.flatMap((node) => node.pinOrder || [])
    const session: LogicalSession<T> = {
      key: segments[0]!.id,
      row,
      segments,
      archived: row.archived,
      badge:
        alert && (alert.badge === '待确认' || row.badge !== '待确认') ? alert.badge : row.badge,
      active: segments.some((node) => node.active),
      sortedAt: Math.max(...segments.map((node) => sessionTimeMs(node.sortedAt))),
      pinOrder: pins.length ? Math.max(...pins) : undefined,
      alert,
      branch: next.has(row.id) || (!!source && owners.has(source.id)),
    }
    for (const node of segments) owners.set(node.id, session)
  }
  return owners
}

/** One entry per conversation, with its delegated work below it. Archived rows group apart. */
export function projectSessions<T extends SessionNode>(nodes: readonly T[]): SessionProjection<T> {
  const owners = mergeHandoffs(nodes)
  const sessions = [...new Set(nodes.flatMap((node) => owners.get(node.id) ?? []))]
  for (const session of sessions) {
    const from = session.segments.find((node) => node.relation?.delegation)?.relation
    if (!from?.delegation) continue
    const { parentId, client } = from.delegation
    const parent = parentId ? owners.get(parentId) : undefined
    if (parent === session) continue
    if (parent && parent.archived === session.archived && parent.row.relation?.scope === from.scope)
      session.parent = parent
    else
      session.orphan = parent
        ? { reason: parent.archived ? 'archived' : 'unlisted', title: parent.row.title }
        : client
          ? { reason: 'client', title: client }
          : { reason: 'unlisted' }
  }
  const rootOf = (session: LogicalSession<T>) => {
    const seen = new Set([session])
    let root = session
    while (root.parent) {
      if (seen.has(root.parent)) return session
      root = root.parent
      seen.add(root)
    }
    return root
  }
  const children = new Map<LogicalSession<T>, LogicalSession<T>[]>()
  for (const session of sessions) {
    const root = rootOf(session)
    if (root === session) children.set(session, children.get(session) ?? [])
    else children.set(root, [...(children.get(root) ?? []), session])
  }
  const order = (items: LogicalSession<T>[]) =>
    sortedSessionRows(items.map((session) => ({ ...sortKeys(session), session }))).map(
      (item) => item.session,
    )
  const groups = sortedSessionRows(
    [...children].map(([root, below]) => ({
      ...sortKeys(root),
      root,
      children: order(below),
      // A pinned task keeps its place at the top, together with the session it belongs to.
      pinOrder: [root, ...below].map((item) => item.pinOrder).sort(comparePinOrder)[0],
    })),
  ).map(({ id: _, ...group }) => group)
  return { groups, sessions, ownerOf: (id) => owners.get(id) }
}

const sortKeys = ({ row, sortedAt, pinOrder }: LogicalSession) => ({
  id: row.id,
  sortedAt,
  pinOrder,
})

/**
 * Keeps a group when the session or any of its tasks matches. When tasks match, only those show
 * and `open` asks to show them; a match of the parent alone keeps its tasks folded as usual.
 */
export function filterSessionGroups<T extends SessionNode>(
  groups: readonly SessionGroup<T>[],
  matches: (session: LogicalSession<T>) => boolean,
): (SessionGroup<T> & { open: boolean })[] {
  return groups.flatMap((group) => {
    const children = group.children.filter(matches)
    if (!children.length && !matches(group.root)) return []
    return [
      { ...group, children: children.length ? children : group.children, open: !!children.length },
    ]
  })
}

export function countBadges(sessions: Iterable<{ badge: SessionBadge }>) {
  const counts = { 待确认: 0, 运行中: 0, 新完成: 0 }
  for (const { badge } of sessions) if (badge) counts[badge] += 1
  return counts
}

/** What a folded session says about its tasks, most urgent first. */
export function delegationSummary(children: readonly LogicalSession[]) {
  const counts = countBadges(children)
  const [badge, text] = counts.待确认
    ? (['待确认', counts.待确认 + ' 待确认'] as const)
    : counts.运行中
      ? (['运行中', counts.运行中 + ' 运行中'] as const)
      : counts.新完成
        ? (['新完成', counts.新完成 + ' 未读'] as const)
        : ([null, children.length + ' 派生'] as const)
  const detail = [
    '共 ' + children.length + ' 个派生子任务',
    counts.待确认 && counts.待确认 + ' 待确认',
    counts.运行中 && counts.运行中 + ' 运行中',
    counts.新完成 && counts.新完成 + ' 未读',
  ]
    .filter(Boolean)
    .join(' · ')
  return { badge, text, detail }
}

/** Folded, unless a task needs attention or is on screen. The user's own choice wins. */
export function opensByDefault({ children }: Pick<SessionGroup, 'children'>): boolean {
  return children.some(
    (child) =>
      child.active || !!child.pinOrder || child.badge === '待确认' || child.badge === '运行中',
  )
}

export function orphanText(orphan: NonNullable<LogicalSession['orphan']>): string {
  if (orphan.reason === 'client') return '由外部客户端 ' + orphan.title + ' 发起'
  if (orphan.reason === 'archived') return '派生自「' + orphan.title + '」（已归档）'
  return '派生自' + (orphan.title ? '「' + orphan.title + '」' : '另一个会话') + '（不在当前列表）'
}
