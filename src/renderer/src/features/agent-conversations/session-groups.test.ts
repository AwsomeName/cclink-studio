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

it('remembers who delegated a nested task and ignores circular relationships', () => {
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

it('keeps actual depths and sorts L2 subtrees by their highest pin and latest activity', () => {
  const { groups, ownerOf } = projectSessions([
    node('l4', by('l3'), { sortedAt: T + 8, pinOrder: 3 }),
    node('l3', by('l2'), { sortedAt: T + 9 }),
    node('l2', by('root'), { pinOrder: 1 }),
    node('root'),
    node('peer', by('root'), { sortedAt: T + 20, pinOrder: 2 }),
    node('recent', by('root')),
    node('latest', by('recent'), { sortedAt: T + 30 }),
    node('leaf', by('root'), { sortedAt: T + 10 }),
  ])
  const group = groups[0]!
  expect(['root', 'l2', 'l3', 'l4'].map((id) => ownerOf(id)?.depth)).toEqual([0, 1, 2, 3])
  expect(ownerOf('l4')?.parent).toBe(ownerOf('l3'))
  expect(group.branches.map((branch) => branch.session.key)).toEqual([
    'l2',
    'peer',
    'recent',
    'leaf',
  ])
  const branch = group.branches[0]!
  expect(branch).toMatchObject({ sortedAt: T + 9, pinOrder: 3 })
  expect(branch.children.map((child) => child.key)).toEqual(['l4', 'l3'])
  expect(group.pinOrder).toBe(3)
  expect(group.children.map((child) => child.depth)).toEqual([3, 2, 2, 1, 1, 1, 1])
  expect(opensByDefault(branch)).toBe(true)
  expect(opensByDefault(group)).toBe(true)
})

it('opens both ancestors for an active capped task even without a status badge', () => {
  const [group] = projectSessions([
    node('root'),
    node('l2', by('root')),
    node('l3', by('l2')),
    node('l4', by('l3'), { active: true }),
  ]).groups
  expect(opensByDefault(group!)).toBe(true)
  expect(opensByDefault(group!.branches[0]!)).toBe(true)
})

it('forces only the matching path open and retains original subtrees on parent-only matches', () => {
  const { groups } = projectSessions([
    node('root'),
    node('l2', by('root')),
    node('l3', by('l2')),
    node('l4', by('l3'), { badge: '运行中' }),
    node('peer', by('root')),
  ])
  const match = (id: string) => filterSessionGroups(groups, (item) => item.key === id)[0]!
  for (const id of ['l3', 'l4']) {
    const group = match(id)
    expect(group.open).toBe(true)
    expect(group.branches).toMatchObject([
      { session: { key: 'l2' }, open: true, children: [{ key: id }] },
    ])
    expect(group.children.map((child) => child.key)).toEqual([id, 'l2'])
  }
  const branch = groups[0]!.branches[0]!
  expect(opensByDefault(branch)).toBe(true)
  expect(match('l2')).toMatchObject({ open: true, branches: [{ open: false }] })
  expect(match('l2').branches[0]!.children).toBe(branch.children)
  expect(match('root').open).toBe(false)
  expect(match('root').branches).toBe(groups[0]!.branches)
  expect(match('root').children).toBe(groups[0]!.children)
})

it('cuts only cycle edges and preserves valid tails regardless of input order', () => {
  const graph = [node('a', by('b')), node('b', by('a')), node('c', by('b')), node('d', by('c'))]
  for (const rows of [graph, [...graph].reverse()]) {
    const { groups, ownerOf } = projectSessions(rows)
    expect(groups.map((group) => group.root.key)).toEqual(['a', 'b'])
    expect(groups[1]!.children.map((child) => child.key)).toEqual(['d', 'c'])
    expect(['a', 'b', 'c', 'd'].map((id) => ownerOf(id)?.depth)).toEqual([0, 0, 1, 2])
    expect(ownerOf('a')?.parent).toBeUndefined()
    expect(ownerOf('b')?.parent).toBeUndefined()
    expect(ownerOf('c')?.parent).toBe(ownerOf('b'))
    expect(ownerOf('d')?.parent).toBe(ownerOf('c'))
    expect(rows.every((item) => !ownerOf(item.id)?.orphan)).toBe(true)
  }
  const chain = [
    node('d', from('c')),
    node('c', from('b')),
    node('b', from('a')),
    node('a', from('b')),
  ]
  expect(handoffLineage(chain, 'd').map((item) => item.id)).toEqual(['b', 'c', 'd'])
  expect(shape(chain)).toEqual([['a'], ['b>c>d']])
})

it('keeps an orphan subtree intact without leaking a foreign parent title', () => {
  const { ownerOf } = projectSessions([
    node('foreign', { scope: 'other' }),
    node('child', by('foreign')),
    node('deep', by('child')),
  ])
  expect(ownerOf('child')?.orphan).toEqual({ reason: 'unlisted' })
  expect(ownerOf('child')?.depth).toBe(0)
  expect(ownerOf('deep')?.parent).toBe(ownerOf('child'))
  expect(ownerOf('deep')?.depth).toBe(1)
})

it('filters every matching subtree independently and summarizes an L2-only hit in full', () => {
  const { groups } = projectSessions([
    node('root'),
    node('a', by('root')),
    node('b', by('root')),
    node('a3', by('a')),
    node('a4', by('a3')),
    node('b3', by('b'), { badge: '待确认' }),
    node('b4', by('b3'), { badge: '新完成' }),
  ])
  const [group] = filterSessionGroups(groups, (item) => ['root', 'a', 'a4', 'b'].includes(item.key))
  expect(group!.open).toBe(true)
  expect(
    group!.branches.map(({ session, children, open }) => [
      session.key,
      open,
      children.map((item) => item.key),
    ]),
  ).toEqual([
    ['a', true, ['a4']],
    ['b', false, ['b3', 'b4']],
  ])
  expect(delegationSummary(group!.branches[1]!.children).text).toBe('1 待确认')
  expect(groups[0]!.children).toHaveLength(6)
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

it('keeps fork ownership at the direct handoff and never labels an archive split as a branch', () => {
  const root = node('a', {}, { badge: '待确认', pinOrder: 4 })
  const b = node('b', from('a'))
  const c = node('c', from('a', 70_000))
  const d = node('d', from('b', 80_000))
  for (const nodes of [
    [root, b, c, d],
    [d, c, b, root],
  ]) {
    const { ownerOf, sessions } = projectSessions(nodes)
    expect(sessions).toHaveLength(2)
    expect(ownerOf('a')).toMatchObject({
      row: { id: 'c' },
      branch: false,
      pinOrder: 4,
      alert: { id: 'a' },
    })
    expect(ownerOf('b')).toMatchObject({ row: { id: 'd' }, branch: true })
  }
  const split = projectSessions([root, { ...b, archived: true }])
  expect(split.sessions.every((session) => !session.branch)).toBe(true)
  const resumed = projectSessions([node('a', { lastUserAt: T + 80_000 }), b])
  expect(resumed.sessions.filter((item) => item.branch).map((item) => item.row.id)).toEqual(['a'])
})

it('keeps native branches sharing a worktree independent of delegation edges', () => {
  const worktree = 'delegate/same'
  const nodes = [
    node('a', { worktree }),
    node('b', { worktree }),
    node('child', { worktree, ...by('a') }),
  ]
  expect(shape(nodes)).toEqual([['a', 'child'], ['b']])
  expect(projectSessions(nodes).ownerOf('b')?.row.relation?.worktree).toBe(worktree)
})
