import { expect, it } from 'vitest'
import {
  delegationSummary,
  filterSessionGroups,
  handoffLineage,
  opensByDefault,
  projectSessions,
  type SessionNode,
  type SessionRelation,
} from './session-groups'

const T = 1_800_000_000_000
const node = (
  id: string,
  relation: Partial<SessionRelation> | null = {},
  extra: Partial<SessionNode> = {},
): SessionNode => ({
  id,
  title: id,
  archived: false,
  badge: null,
  active: false,
  sortedAt: T,
  updatedAt: T,
  relation: relation ? { scope: 'p', harness: 'codex', label: 'Codex', ...relation } : undefined,
  ...extra,
})
const from = (sourceId: string, after = 60_000) => ({
  handoff: { sourceId, sourceHarness: 'codex', createdAt: T + after },
})
const by = (parentId: string) => ({ delegation: { parentId } })
const shape = (nodes: SessionNode[]) =>
  projectSessions(nodes).groups.map(({ root, children }) => [
    root.segments.map((item) => item.id).join('>'),
    ...children.map((child) => child.row.id),
  ])

it('makes one row of a handoff chain and gathers its state', () => {
  const nodes = [
    node('a', {}, { pinOrder: 7, badge: '待确认' }),
    node('b', from('a'), { active: true, badge: '运行中' }),
    node('c', from('b', 90_000), { sortedAt: T + 5 }),
  ]
  const { groups, ownerOf } = projectSessions(nodes)
  expect(groups).toHaveLength(1)
  expect(groups[0]!.root).toMatchObject({
    key: 'a',
    row: { id: 'c' },
    badge: '待确认',
    alert: { id: 'a' },
    active: true,
    pinOrder: 7,
    sortedAt: T + 5,
    branch: false,
  })
  expect(ownerOf('a')).toBe(ownerOf('c'))
  // A result left unread in an earlier segment was superseded by the handoff.
  nodes[0] = node('a', {}, { badge: '新完成' })
  nodes[1] = node('b', from('a'))
  expect(projectSessions(nodes).groups[0]!.root.badge).toBeNull()
})

it('splits only when the user went on in an earlier segment or handed it off twice', () => {
  const next = node('b', from('a'))
  expect(shape([node('a', {}, { updatedAt: T + 62_000 }), next])).toEqual([['a>b']])
  expect(shape([node('a', {}, { updatedAt: T + 90_000 }), next])).toHaveLength(2)
  // The user's own message decides when it is known, not a late update.
  expect(shape([node('a', { lastUserAt: T }, { updatedAt: T + 90_000 }), next])).toEqual([['a>b']])
  const twice = projectSessions([node('a'), next, node('c', from('a', 70_000))])
  expect(twice.sessions.map((item) => [item.segments.length, item.branch])).toEqual(
    expect.arrayContaining([
      [2, false],
      [1, true],
    ]),
  )
})

it('follows only verified edges', () => {
  const next = node('b', from('a'))
  expect(shape([next])).toEqual([['b']])
  expect(shape([node('a', { scope: 'other' }), next])).toHaveLength(2)
  expect(shape([node('a', { harness: 'claude-code' }), next])).toHaveLength(2)
  expect(shape([node('a', from('b')), next])).toHaveLength(2)
  expect(shape([node('a', null), node('b', null)])).toHaveLength(2)
  const line = [node('a'), next, node('x', from('a')), node('d', from('b'))]
  expect(handoffLineage(line, 'd').map((item) => item.id)).toEqual(['a', 'b', 'd'])
  expect(handoffLineage([node('a', from('b')), next], 'b').map((item) => item.id)).toEqual(['b'])
})

it('keeps an open conversation whose earlier segment is archived, but never archives it', () => {
  expect(shape([node('a', {}, { archived: true }), node('b', from('a'))])).toEqual([['a>b']])
  const [open] = projectSessions([
    node('a', {}, { sortedAt: T + 1 }),
    node('b', from('a'), { archived: true }),
  ]).groups
  expect(open!.root).toMatchObject({ row: { id: 'a' }, archived: false })
})

it('keeps a task with its session whichever segment delegated it', () => {
  const chain = [node('a'), node('b', from('a'))]
  expect(shape([...chain, node('t', by('a'))])).toEqual([['a>b', 't']])
  expect(shape([...chain, node('t', by('b'))])).toEqual([['a>b', 't']])
  // The task may change its AI as well.
  expect(shape([...chain, node('t', by('a')), node('u', from('t'))])).toEqual([['a>b', 'u']])
})

it('indents once and remembers who delegated a nested task', () => {
  const { groups } = projectSessions([
    node('root'),
    node('child', by('root')),
    node('deep', by('child')),
  ])
  expect(groups).toHaveLength(1)
  expect(groups[0]!.children.find((item) => item.row.id === 'deep')!.parent!.row.id).toBe('child')
  // A circle hides nothing.
  expect(
    shape([node('x', by('y')), node('y', by('x'))])
      .flat()
      .sort(),
  ).toEqual(['x', 'y'])
})

it('shows tasks without a listed parent on their own, with the reason', () => {
  const { sessions } = projectSessions([
    node('closed', {}, { archived: true }),
    node('a', by('closed')),
    node('b', by('elsewhere')),
    node('c', { delegation: { client: 'local-cli' } }),
  ])
  expect(sessions.map((item) => item.orphan?.reason)).toEqual([
    undefined,
    'archived',
    'unlisted',
    'client',
  ])
  expect(sessions.every((item) => !item.parent)).toBe(true)
})

it('filters parents and tasks alike and opens a group for a matching task', () => {
  const { groups } = projectSessions([
    node('root'),
    node('one', by('root')),
    node('two', by('root')),
    node('other'),
  ])
  const find = (id: string) =>
    filterSessionGroups(groups, (item) => item.row.id === id).map((group) => [
      group.root.row.id,
      group.open,
      group.children.length,
    ])
  expect(find('two')).toEqual([['root', true, 1]])
  expect(find('root')).toEqual([['root', false, 2]])
  expect(find('none')).toEqual([])
})

it('sums up folded tasks by urgency, and a pinned task lifts its group', () => {
  const children = (badges: SessionNode['badge'][]) =>
    projectSessions([
      node('root'),
      ...badges.map((badge, index) => node('t' + index, by('root'), { badge })),
    ]).groups[0]!.children
  expect(delegationSummary(children([null, '运行中', '待确认'])).text).toBe('1 待确认')
  expect(delegationSummary(children([null, '新完成'])).text).toBe('1 未读')
  expect(delegationSummary(children([null, null])).text).toBe('2 派生')
  expect(opensByDefault({ children: children([null, '新完成']) })).toBe(false)
  expect(opensByDefault({ children: children(['运行中']) })).toBe(true)
  const [first] = projectSessions([
    node('new', {}, { sortedAt: T + 9 }),
    node('root'),
    node('t', by('root'), { pinOrder: 3 }),
  ]).groups
  expect(first).toMatchObject({ root: { row: { id: 'root' } }, pinOrder: 3 })
})
