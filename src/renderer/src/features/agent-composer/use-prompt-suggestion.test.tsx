// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
  const { text, dismiss } = usePromptSuggestion(source, state)
  return <button onClick={() => dismiss('user')}>{text}</button>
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
  vi.unstubAllGlobals()
})

it('keeps a late result only for the observed turn and distinguishes hidden from interrupted', () => {
  show({ ...turn, completed: false })
  show({ ...turn, workspaceKey: '/b' })
  deliver()
  expect(host.textContent).toBe('')
  show(turn, { hidden: true })
  expect(host.textContent).toBe('')
  show(turn)
  expect(host.textContent).toBe('继续检查')
  show(turn, { interrupted: true })
  show(turn)
  deliver()
  expect(host.textContent).toBe('')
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

it('keeps registerPromptSuggestionTurn idempotent and never resets a dismissed slot', () => {
  act(() =>
    registerPromptSuggestionTurn({
      workspaceKey: '/a',
      conversationId: 'c',
      runId: 'one',
      runtime: 'claude-local',
    }),
  )
  show({ ...turn, completed: false }, { interrupted: true })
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
