// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '../../stores/settings-store'
import {
  deliverPromptSuggestion,
  usePromptSuggestion,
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
function Composer({ source, blocked = false }: { source: SuggestionSource; blocked?: boolean }) {
  const { text, dismiss } = usePromptSuggestion(source, blocked)
  return <button onClick={dismiss}>{text}</button>
}
function show(source: SuggestionSource, blocked = false) {
  act(() => root.render(<Composer source={source} blocked={blocked} />))
}
function deliver(source = turn) {
  act(() =>
    deliverPromptSuggestion({ ...source, type: 'prompt_suggestion', suggestion: '继续检查' }),
  )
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

it('keeps a late result only for the observed turn and waits for a usable composer', () => {
  show({ ...turn, completed: false })
  show({ ...turn, workspaceKey: '/b' })
  deliver()
  expect(host.textContent).toBe('')
  show(turn, true)
  expect(host.textContent).toBe('')
  show(turn)
  expect(host.textContent).toBe('继续检查')
  show(turn, true)
  show(turn)
  deliver()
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
