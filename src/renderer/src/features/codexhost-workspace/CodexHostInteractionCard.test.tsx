import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { InteractionCard } from './CodexHostAgentPanel'

afterEach(() => vi.unstubAllGlobals())
it('renders choice, free-text and offline controls for a pending question', () => {
  vi.stubGlobal('React', React)
  const html = renderToStaticMarkup(
    <InteractionCard
      disabled
      sessionId="s"
      interaction={{
        requestId: 'r',
        title: 'Choose',
        description: '',
        native: false,
        actions: [],
        questions: [
          {
            id: 'one',
            prompt: 'Preferred options',
            choices: ['A', 'B'],
            multiple: true,
            freeText: true,
            optional: false,
          },
        ],
      }}
    />,
  )
  expect(html).toContain('待回答')
  expect(html.match(/type="checkbox"/g)).toHaveLength(2)
  expect(html).toContain('aria-label="Preferred options"')
  expect(html).toContain('<fieldset disabled')
  expect(html).toMatch(/<button[^>]*disabled[^>]*>提交回答/)
})
it('labels tool denial separately from a native cancel', () => {
  vi.stubGlobal('React', React)
  for (const stopsTurn of [true, false]) {
    const html = renderToStaticMarkup(
      <InteractionCard
        disabled={false}
        sessionId="s"
        interaction={{
          requestId: 'r',
          title: 'Run?',
          description: '',
          native: stopsTurn,
          actions: [{ id: 'cancel', effect: 'deny', label: 'Cancel', stopsTurn }],
        }}
      />,
    )
    expect(html).toContain(stopsTurn ? '>拒绝并停止本轮<' : '>拒绝<')
  }
})
