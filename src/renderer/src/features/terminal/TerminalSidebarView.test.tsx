import { it, expect } from 'vitest'
import type { TerminalSessionSummary } from '@shared/ipc/terminal'
import type { Tab } from '../../types'
import {
  buildTerminalTabDraftFromSession,
  buildTerminalRecordTabDraft,
} from '../../utils/terminal-tab'
import { groupTerminals } from './TerminalSidebarView'

it('separates open, attachable and final sessions, folds predecessors before paging', () => {
  const ref = { kind: 'local', path: '/here' } as const
  const session = (
    sessionId: string,
    patch: Partial<TerminalSessionSummary> = {},
  ): TerminalSessionSummary => ({
    sessionId,
    runtime: {
      workspaceRef: ref,
      cwd: ref.path,
      location: 'local',
      transport: 'local',
      backend: 'local-shell',
    },
    createdAt: 0,
    updatedAt: 1,
    attachable: false,
    fromCodeBlock: false,
    status: 'exited',
    ...patch,
  })
  const open = session('open', { status: 'running', attachable: true })
  const record = session('record')
  const tabs: Tab[] = [
    { ...buildTerminalTabDraftFromSession(open), id: '1' },
    { ...buildTerminalRecordTabDraft(record), id: '2' },
  ]
  const sessions = [
    open,
    record,
    session('detached', { status: 'running', attachable: true }),
    session('pending', { status: 'starting' }),
    session('outside', {
      runtime: { ...open.runtime, workspaceRef: { kind: 'local', path: '/other' } },
    }),
    session('a'),
    session('b', { resumedFromSessionId: 'a' }),
    session('c', { resumedFromSessionId: 'b', status: 'error' }),
    ...Array.from({ length: 40 }, (_, i) => session(String(i))),
  ]
  const first = groupTerminals(sessions, tabs, ref)
  expect(first.opened.map((row) => row.session.sessionId)).toEqual(['open', 'record'])
  expect(first.background.map((row) => row.session.sessionId)).toEqual(['detached'])
  expect(first.history).toHaveLength(20)
  expect(first.history[0].session.sessionId).toBe('c')
  expect(first.more).toBe(true)
  expect(groupTerminals(sessions, tabs, ref, 40).history).toHaveLength(40)
  const all = groupTerminals(sessions, tabs, ref, 60)
  expect(all.history).toHaveLength(41)
  expect(all.more).toBe(false)

  const active = { ...open, resumedFromSessionId: 'middle' }
  const grouped = groupTerminals(
    [
      active,
      session('middle', { resumedFromSessionId: 'old' }),
      session('old'),
      session('bg', { status: 'running', attachable: true, resumedFromSessionId: 'bgOld' }),
      session('bgOld'),
      session('broken', { resumedFromSessionId: 'gone' }),
      session('loop', { resumedFromSessionId: 'loop' }),
      session('one', { resumedFromSessionId: 'two' }),
      session('two', { resumedFromSessionId: 'one' }),
      session('invalid', { resumedFromSessionId: 'bg' }),
    ],
    [tabs[0], tabs[0]],
    ref,
  )
  expect(grouped.opened).toHaveLength(1)
  expect(grouped.background.map((r) => r.session.sessionId)).toEqual(['bg'])
  expect(grouped.history.map((r) => r.session.sessionId)).toEqual([
    'broken',
    'loop',
    'one',
    'invalid',
  ])
})
