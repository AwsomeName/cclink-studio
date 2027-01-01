// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PromptSuggestionResult, PromptSuggestionRequest } from '@shared/prompt-suggestion'
import { useSettingsStore } from '../../stores/settings-store'
import {
  deliverPromptSuggestion,
  registerPromptSuggestionTurn,
  syncPromptSuggestionRuntime,
  usePromptSuggestion,
  type PromptSuggestionState,
  type SuggestionSource,
} from './use-prompt-suggestion'

const turn = {
  workspaceKey: '/a',
  conversationId: 'c',
  runtime: 'claude-local',
  runId: 'one',
  completed: true,
}
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
function Composer({
  source,
  state = {},
}: {
  source: SuggestionSource
  state?: PromptSuggestionState
}) {
  const { text, dismiss, requestManualSuggestion, waiting, notice, recordAccepted } =
    usePromptSuggestion(source, state)
  return (
    <>
      <button onClick={() => dismiss()} onDoubleClick={requestManualSuggestion}>
        {text ?? notice ?? (waiting ? 'pending' : '')}
      </button>
      <button aria-label="采纳建议" onClick={recordAccepted} />
    </>
  )
}
function show(source: SuggestionSource, state: PromptSuggestionState = {}) {
  act(() => root.render(<Composer source={source} state={state} />))
}
function deliver(source = turn, suggestion = '继续检查') {
  act(() => deliverPromptSuggestion({ ...source, type: 'prompt_suggestion', suggestion }))
}
function toggle(promptSuggestions: boolean) {
  act(() =>
    useSettingsStore.setState(({ settings }) => ({ settings: { ...settings, promptSuggestions } })),
  )
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  toggle(false)
  toggle(true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps the preview across reversible edits and isolates other workspaces', () => {
  show({ ...turn, completed: false })
  show({ ...turn, workspaceKey: '/b' })
  deliver()
  expect(host.textContent).toBe('')
  show(turn, { hidden: true })
  expect(host.textContent).toBe('')
  show(turn)
  expect(host.textContent).toBe('继续检查')
  show(turn, { hidden: true })
  expect(host.textContent).toBe('')
  show(turn)
  expect(host.textContent).toBe('继续检查')
})

it('caches a late result under a draft and keeps it after acceptance and deletion', () => {
  const log = vi.spyOn(console, 'info')
  show({ ...turn, completed: false })
  show(turn, { hidden: true })
  deliver()
  expect(host.textContent).toBe('')
  show(turn)
  expect(host.textContent).toBe('继续检查')
  act(() => {
    host.querySelector<HTMLButtonElement>('button[aria-label="采纳建议"]')!.click()
  })
  expect(log).toHaveBeenCalledWith(
    '[AgentSuggestion]',
    expect.objectContaining({ event: 'accepted' }),
  )
  log.mockRestore()
  show(turn, { hidden: true })
  expect(localStorage.getItem('cclink.composer.suggestions.v1')).toContain('继续检查')
  show(turn)
  expect(host.textContent).toBe('继续检查')
})

it('does not permanently dismiss when hidden during running (e.g. approval, question, directSending)', () => {
  show({ ...turn, completed: false }, { hidden: true })
  deliver()
  show(turn, { hidden: true })
  expect(host.textContent).toBe('')
  show(turn, { hidden: false })
  expect(host.textContent).toBe('继续检查')
})

it('allows existing persistent mounts across turns, but dismisses when a new mount is added', () => {
  const baseline = ['skill:s1:1', 'res:file-a']
  show({ ...turn, completed: false }, { persistentMountIds: baseline })
  deliver()
  show(turn, { persistentMountIds: baseline })
  expect(host.textContent).toBe('继续检查')

  // Removing an existing persistent mount does not dismiss, but adding a new one does.
  show(turn, { persistentMountIds: ['skill:s1:1'] })
  expect(host.textContent).toBe('继续检查')
  show(turn, { persistentMountIds: ['skill:s1:1', 'res:file-a'] })
  expect(host.textContent).toBe('')
  show(turn, { persistentMountIds: ['skill:s1:1'] })
  expect(host.textContent).toBe('')
})

it('receives suggestions for unmounted background runs registered via lifecycle and resists stale views', () => {
  act(() =>
    registerPromptSuggestionTurn({
      workspaceKey: '/a',
      conversationId: 'c',
      runId: 'bg-run',
      runtime: 'codex',
      persistentMountIds: ['skill:s1:1'],
    }),
  )
  // A stale view still rendering an older completed run must not erase the newly registered slot.
  show({ ...turn, runId: 'old-run', runtime: 'codex', completed: true })
  // Runtime refinement in stream keeps the registered slot aligned.
  act(() => syncPromptSuggestionRuntime('/a', 'c', 'bg-run', 'claude-code'))
  deliver({ ...turn, runId: 'bg-run', runtime: 'claude-code' }, '后台建议')
  show(
    { ...turn, runId: 'bg-run', runtime: 'claude-code', completed: true },
    { persistentMountIds: ['skill:s1:1'] },
  )
  expect(host.textContent).toBe('后台建议')
})

it('does not relabel a cached preview when the actual runtime changes to agy', () => {
  show({ ...turn, completed: false })
  deliver()
  act(() => syncPromptSuggestionRuntime('/a', 'c', 'one', 'agy'))
  show({ ...turn, runtime: 'agy' })
  expect(host.textContent).toBe('')
  expect(localStorage.getItem('cclink.composer.suggestions.v1')).toBeNull()
  deliver({ ...turn, runtime: 'agy' }, '新的建议')
  expect(host.textContent).toBe('新的建议')
})

it('keeps registerPromptSuggestionTurn idempotent and never resets a dismissed slot', () => {
  act(() =>
    registerPromptSuggestionTurn({
      workspaceKey: '/a',
      conversationId: 'c',
      runId: 'one',
      runtime: 'claude-local',
    }),
  )
  show(turn)
  act(() => host.querySelector('button')!.click())
  act(() =>
    registerPromptSuggestionTurn({
      workspaceKey: '/a',
      conversationId: 'c',
      runId: 'one',
      runtime: 'claude-local',
    }),
  )
  deliver()
  show(turn)
  expect(host.textContent).toBe('')
})

it('dismisses in all mounted views and ignores duplicates after a remount', () => {
  show({ ...turn, completed: false })
  deliver()
  act(() =>
    root.render(
      <>
        <Composer source={turn} />
        <Composer source={turn} />
      </>,
    ),
  )
  expect(host.textContent).toBe('继续检查继续检查')
  act(() => host.querySelector('button')!.click())
  expect(host.textContent).toBe('')
  show(turn)
  deliver()
  expect(host.textContent).toBe('')
})

it.each(['disabled', 'next turn', 'new runtime'])('drops the old preview when %s', (reason) => {
  show({ ...turn, completed: false })
  deliver()
  show(turn)
  expect(host.textContent).toBe('继续检查')
  if (reason === 'disabled') {
    act(() => root.render(null))
    toggle(false)
    toggle(true)
  } else if (reason === 'next turn') show({ ...turn, runId: 'two', completed: false })
  else show({ ...turn, runtime: 'codex' })
  show(turn)
  deliver()
  expect(host.textContent).toBe('')
})

const manual = { ...turn, manualTurns: () => [{ role: 'assistant' as const, text: '检查完毕' }] }
function controlledAgent() {
  const replies: Array<(result: PromptSuggestionResult) => void> = []
  const agent = {
    requestPromptSuggestion: vi.fn(
      (_input: PromptSuggestionRequest) =>
        new Promise<PromptSuggestionResult>((resolve) => replies.push(resolve)),
    ),
    cancelPromptSuggestion: vi.fn(async (_id: string) => {}),
  }
  vi.stubGlobal('cclinkStudio', { agent })
  const start = () =>
    act(() => {
      host.querySelector('button')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
  return { ...agent, start, replies }
}

it('reopens a dismissed turn explicitly, ignores automatic and stale results, cancels even from null', async () => {
  const agent = controlledAgent()
  show({ ...manual, completed: false })
  deliver()
  show(manual)
  act(() => host.querySelector('button')!.click())
  agent.start()
  agent.start()
  deliver()
  expect(host.textContent).toBe('pending')
  expect(agent.requestPromptSuggestion).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('cclink.composer.suggestions.v1')).toBeNull()
  show(manual, { hidden: true })
  expect(agent.cancelPromptSuggestion).toHaveBeenCalledWith(
    agent.requestPromptSuggestion.mock.calls[0][0].requestId,
  )
  show(manual)
  agent.start()
  await act(async () => agent.replies[0]({ status: 'ok', suggestion: '过期' }))
  expect(host.textContent).toBe('pending')
  await act(async () => agent.replies[1]({ status: 'ok', suggestion: '新建议' }))
  expect(host.textContent).toBe('新建议')
  const saved = JSON.parse(localStorage.getItem('cclink.composer.suggestions.v1')!)
  expect(Object.keys(saved[0]).sort()).toEqual([
    'conversationId',
    'runId',
    'runtime',
    'suggestion',
    'workspaceKey',
  ])
})

it('only cancels when the initiating view unmounts or the setting turns off', async () => {
  const agent = controlledAgent()
  const views = (a: boolean, b: boolean) =>
    act(() =>
      root.render(
        <>
          {a && <Composer key="a" source={manual} />}
          {b && <Composer key="b" source={manual} />}
        </>,
      ),
    )
  views(true, true)
  agent.start()
  views(true, false)
  expect(agent.cancelPromptSuggestion).not.toHaveBeenCalled()
  views(false, true)
  expect(agent.cancelPromptSuggestion).toHaveBeenCalledTimes(1)
  agent.start()
  toggle(false)
  toggle(true)
  await act(async () =>
    agent.replies.forEach((resolve) => resolve({ status: 'ok', suggestion: '过期' })),
  )
  expect(agent.cancelPromptSuggestion).toHaveBeenCalledTimes(2)
  expect(host.textContent).toBe('')
})

it.each(['timeout', 'unavailable', 'empty', 'filtered', 'disabled', 'cancelled'] as const)(
  'shows only transient feedback for %s',
  async (status) => {
    vi.useFakeTimers()
    const agent = controlledAgent()
    show(manual)
    agent.start()
    await act(async () => agent.replies[0]({ status }))
    expect(host.textContent).toBe(
      status === 'timeout' || status === 'unavailable'
        ? '建议生成失败，按 Tab 或 Enter 重试'
        : status === 'empty' || status === 'filtered'
          ? '暂无合适建议'
          : '',
    )
    expect(localStorage.getItem('cclink.composer.suggestions.v1')).toBeNull()
    act(() => vi.advanceTimersByTime(2500))
    expect(host.textContent).toBe('')
  },
)
