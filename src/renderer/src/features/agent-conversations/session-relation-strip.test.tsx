// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { projectSessions, type SessionNode, type SessionRelation } from './session-groups'
import { useSessionGroupExpansion } from './session-group-view'
import { SessionRelationStrip } from './session-relation-strip'
import { normalizeWorkspaceLayout, useUIStore } from '../../stores/ui-store'
import { useCommandStore } from '../../stores/command-store'
import type { SessionTarget } from '../context-actions/domains/session-menu'

let root: Root
let host: HTMLDivElement
const open = vi.fn()
const node = (
  id: string,
  title: string,
  relation: Partial<SessionRelation> = {},
  extra: Partial<SessionNode> = {},
): SessionNode => ({
  id,
  title,
  archived: false,
  badge: null,
  active: false,
  sortedAt: 1,
  updatedAt: 1,
  relation: { scope: 'p', harness: 'codex', label: 'Codex', ...relation },
  ...extra,
})
const handoff = { sourceId: 'a', sourceHarness: 'codex', createdAt: 1_800_000_000_000 }
const nodes = [
  node('a', '主会话'),
  node('b', '主会话', { handoff, harness: 'antigravity', label: 'agy' }),
  node(
    't',
    '子任务',
    { delegation: { parentId: 'a' }, worktree: 'fix-1', harness: 'claude-code', label: 'Claude' },
    { badge: '待确认' },
  ),
  node('plain', '普通'),
]
const show = (sessionId: string) =>
  act(() =>
    root.render(
      <SessionRelationStrip
        projection={projectSessions(nodes)}
        sessionId={sessionId}
        onOpen={open}
      />,
    ),
  )
const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find((item) => item.textContent!.includes(text))!
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  open.mockClear()
  useSessionGroupExpansion.setState({ expanded: {} })
  useUIStore.setState({ delegatedTasksCollapsed: false })
  vi.unstubAllGlobals()
})

it('leads from a task to where its parent goes on now, and names the worktree', () => {
  show('t')
  expect(host.textContent).toContain('派生自：主会话agy')
  expect(host.textContent).toContain('worktree · fix-1')
  act(() => button('主会话').click())
  expect(open).toHaveBeenCalledWith('b')
})

it('switches to a task and unfolds the parent in the lists', () => {
  show('b')
  expect(host.textContent).toContain('已派生子任务 (1)')
  const task = host.querySelector<HTMLButtonElement>('.session-relation-task button')!
  expect(task.textContent).toContain('待确认')
  act(() => task.click())
  expect(open).toHaveBeenCalledWith('t')
  expect(useSessionGroupExpansion.getState().expanded).toEqual({ a: true })
})

it('shows the full path and reveals both folded ancestors when navigating deep tasks', () => {
  const projection = projectSessions([
    ...nodes,
    node('g', '孙任务', { delegation: { parentId: 't' } }),
    node('gg', '曾孙任务', { delegation: { parentId: 'g' } }),
  ])
  const visit = (sessionId: string) =>
    act(() =>
      root.render(
        <SessionRelationStrip projection={projection} sessionId={sessionId} onOpen={open} />,
      ),
    )
  const fold = () => {
    const { setExpanded } = useSessionGroupExpansion.getState()
    setExpanded('a', false)
    setExpanded('t', false)
  }
  fold()
  visit('t')
  act(() => button('孙任务').click())
  expect(open).toHaveBeenLastCalledWith('g')
  expect(useSessionGroupExpansion.getState().expanded).toMatchObject({ a: true, t: true })

  visit('g')
  expect(host.textContent).toContain('↳ 派生路径：主会话agy→子任务Claude')
  fold()
  act(() => button('曾孙任务').click())
  expect(open).toHaveBeenLastCalledWith('gg')
  expect(useSessionGroupExpansion.getState().expanded).toMatchObject({ a: true, t: true, g: true })

  visit('gg')
  expect(host.textContent).toContain('↳ 派生路径：主会话agy→子任务Claude→孙任务Codex')
  fold()
  act(() => button('孙任务').click())
  expect(open).toHaveBeenLastCalledWith('g')
  expect(useSessionGroupExpansion.getState().expanded).toMatchObject({ a: true, t: true })
  act(() => button('子任务').click())
  expect(open).toHaveBeenLastCalledWith('t')
  act(() => button('主会话').click())
  expect(open).toHaveBeenLastCalledWith('b')
})

it('links to the continuing rows but expands original keys across forks and archived segments', () => {
  const next = (id: string, sourceId: string, delta = 0) =>
    node(id, id, { handoff: { ...handoff, sourceId, createdAt: handoff.createdAt + delta } })
  const projection = projectSessions([
    node('a', 'old root', {}, { archived: true }),
    next('fork', 'a'),
    next('rootNow', 'a', 1),
    node('child', 'old child', { delegation: { parentId: 'a' } }),
    next('childNow', 'child'),
    node('deep', 'old deep', { delegation: { parentId: 'child' } }, { archived: true }),
    next('deepNow', 'deep'),
    node('last', 'fourth', { delegation: { parentId: 'deep' } }),
  ])
  expect(projection.ownerOf('last')?.depth).toBe(3)
  expect(projection.ownerOf('fork')?.branch).toBe(true)
  const group = projection.groups.find((item) => item.root.key === 'a')!
  expect(group.branches[0]!.session.key).toBe('child')
  expect(group.branches[0]!.children.map((item) => item.key).sort()).toEqual(['deep', 'last'])
  act(() =>
    root.render(<SessionRelationStrip projection={projection} sessionId="last" onOpen={open} />),
  )
  expect(Array.from(host.querySelectorAll('b'), (item) => item.textContent)).toEqual([
    'rootNow',
    'childNow',
    'deepNow',
  ])
  for (const id of ['rootNow', 'childNow', 'deepNow']) {
    act(() => button(id).click())
    expect(open).toHaveBeenLastCalledWith(id)
  }
  expect(useSessionGroupExpansion.getState().expanded).toEqual({ a: true, child: true })
})

it('returns from an earlier segment, and stays away from an ordinary session', () => {
  show('a')
  expect(host.textContent).toContain('正在查看原段 · Codex')
  act(() => button('返回当前段').click())
  expect(open).toHaveBeenCalledWith('b')
  show('plain')
  expect(host.textContent).toBe('')
})

it.each(['运行中', '待确认'] as const)('opens the correct earlier segment for %s', (badge) => {
  const projection = projectSessions([{ ...nodes[0]!, badge }, nodes[1]!])
  act(() =>
    root.render(<SessionRelationStrip projection={projection} sessionId="b" onOpen={open} />),
  )
  expect(host.textContent).toContain('原段仍有任务')
  act(() => button('Codex · ' + badge).click())
  expect(open).toHaveBeenCalledWith('a')
})

it('refreshes an independent local branch strip on projection alone and restores it after restart', async () => {
  const { useAgentStore } = await import('../../stores/agent-store')
  const { LocalSessionRelations } = await import('./local-session-sidebar')
  const { createAgentConversationState } = await import('./conversation-state')
  const { buildAgentConversationWorkspaceSnapshot, normalizeConversationSnapshot } =
    await import('./conversation-workspace-state')
  const ref = { kind: 'local' as const, path: '/tmp/project' }
  const chat = createAgentConversationState('agent-2-branch', {
    workspaceRef: ref,
    runtimeBinding: { kind: 'codex' },
  })
  const id = chat.id
  const original = useAgentStore.getState()
  try {
    useAgentStore.setState({
      conversations: { [id]: chat },
      conversationOrder: [id],
      activeConversationId: id,
    })
    act(() => root.render(<LocalSessionRelations sessionId={id} pinned={false} />))
    expect(host.textContent).toBe('')
    const update = (name: string) =>
      act(() =>
        useAgentStore.setState((state) => ({
          conversations: { [id]: { ...state.conversations[id], delegationWorktree: name } },
        })),
      )
    update('delegate/first')
    expect(host.textContent).toBe('worktree · delegate/first')
    update('delegate/second')
    expect(host.textContent).toBe('worktree · delegate/second')
    const saved = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), ref.path)
    const restored = normalizeConversationSnapshot(JSON.parse(JSON.stringify(saved)), ref)!
    act(() => useAgentStore.setState(restored))
    expect(host.textContent).toBe('worktree · delegate/second')
    expect(host.querySelector('button')).toBeNull()
    for (const invalid of [
      'main',
      'delegate/../bad',
      'delegate/x.lock',
      'delegate/a\n',
      { path: '/tmp', branch: 'delegate/fake' },
    ]) {
      const forged = {
        ...saved,
        conversations: { [id]: { ...saved.conversations[id], delegationWorktree: invalid } },
      }
      act(() => useAgentStore.setState(normalizeConversationSnapshot(forged, ref)!))
      expect(host.textContent).toBe('')
    }
  } finally {
    act(() => useAgentStore.setState(original))
  }
})

it('offers actions on deep paths and independent rows only with a target and available parent', () => {
  const render = (rows: SessionNode[], id = 'g') =>
    act(() =>
      root.render(
        <SessionRelationStrip
          projection={projectSessions(rows)}
          sessionId={id}
          onOpen={open}
          target={{ kind: 'thread', workspaceKey: 'p', conversationId: id }}
        />,
      ),
    )
  show('t')
  expect(button('提级为独立会话')).toBeUndefined()
  render(nodes, 't')
  expect(button('提级为独立会话')).toBeTruthy()
  expect(host.textContent).toContain('worktree · fix-1')
  const task = node('g', '孙任务', { delegation: { parentId: 't' } })
  render([...nodes, task])
  expect(host.textContent).toContain('派生路径')
  expect(button('提级为独立会话')).toBeTruthy()
  const independent = { ...task, independentAt: 10 }
  render([...nodes, independent])
  expect(host.textContent).toContain('已提级为独立会话（原派生自「子任务」）')
  expect(button('放回原父会话')).toBeTruthy()
  for (const parent of [[], [{ ...nodes[2], archived: true }]]) {
    render([...parent, independent])
    expect(host.textContent).toContain(parent.length ? '已归档' : '不在当前列表')
    expect(host.querySelector('button')).toBeNull()
  }
  render([
    { ...nodes[2], archived: true },
    { ...independent, archived: true },
  ])
  expect(host.querySelector('.session-relation-action')).toBeNull()
})

it('folds the delegated tasks to a summary and keeps the choice in the workspace layout', () => {
  show('b')
  const toggle = () => button('已派生子任务')
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  act(() => toggle().click())
  expect(button('子任务 (1)').textContent).toContain('1 待确认')
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('.session-relation-task')).toBeNull()
  expect(normalizeWorkspaceLayout(useUIStore.getState()).delegatedTasksCollapsed).toBe(true)
  expect(normalizeWorkspaceLayout({ delegatedTasksCollapsed: 'yes' }).delegatedTasksCollapsed).toBe(
    false,
  )
  act(() => toggle().click())
  expect(host.querySelector('.session-relation-task')).toBeTruthy()
})

it.each([
  ['thread', 'agent.archiveConversation', 'conversationId'],
  ['codexhost-thread', 'codexHost.archiveConversation', 'sessionId'],
] as const)('archives a finished %s task without opening it', async (kind, command, field) => {
  const execute = vi
    .spyOn(useCommandStore.getState(), 'executeCommand')
    .mockResolvedValue({ ok: true })
  const target = { kind, workspaceKey: 'p', [field]: 'b' } as SessionTarget
  const render = (badge: SessionNode['badge']) =>
    act(() =>
      root.render(
        <SessionRelationStrip
          projection={projectSessions([nodes[0]!, nodes[1]!, { ...nodes[2]!, badge }])}
          sessionId="b"
          onOpen={open}
          target={target}
        />,
      ),
    )
  const close = () => host.querySelector<HTMLButtonElement>('.session-relation-archive')!
  for (const badge of ['运行中', '待确认'] as const) {
    render(badge)
    expect(close().disabled).toBe(true)
  }
  render('新完成')
  await act(async () => close().click())
  expect(execute).toHaveBeenCalledExactlyOnceWith(command, {
    source: 'toolbar',
    target: { kind, surface: 'project-dock', workspaceKey: 'p', [field]: 't' },
  })
  expect(open).not.toHaveBeenCalled()
  execute.mockRestore()
})
