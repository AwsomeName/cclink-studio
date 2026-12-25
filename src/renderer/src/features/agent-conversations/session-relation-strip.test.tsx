// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { projectSessions, type SessionNode, type SessionRelation } from './session-groups'
import { useSessionGroupExpansion } from './session-group-view'
import { SessionRelationStrip } from './session-relation-strip'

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
  expect(button('子任务').textContent).toContain('待确认')
  act(() => button('子任务').click())
  expect(open).toHaveBeenCalledWith('t')
  expect(useSessionGroupExpansion.getState().expanded).toEqual({ a: true })
})

it('returns from an earlier segment, and stays away from an ordinary session', () => {
  show('a')
  expect(host.textContent).toContain('正在查看原段 · Codex')
  act(() => button('返回当前段').click())
  expect(open).toHaveBeenCalledWith('b')
  show('plain')
  expect(host.textContent).toBe('')
})
