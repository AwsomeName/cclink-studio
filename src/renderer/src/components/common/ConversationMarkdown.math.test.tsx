// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConversationMarkdown } from './ConversationMarkdown'
import { copyMarkdownCode } from '../../features/markdown/copy-markdown-code'

vi.mock('../../features/markdown/copy-markdown-code', () => ({ copyMarkdownCode: vi.fn() }))

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  React.act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function show(source: string) {
  React.act(() => root.render(<ConversationMarkdown source={source} />))
}

it('typesets complex numeric, symbolic and text expressions in real KaTeX', async () => {
  const formulas = [
    '10^{24}',
    '39.3\\%',
    '>',
    '+',
    '\\ne',
    '2\\overline{\\mathcal A}\\Sigma_\\tau\\tau \\ge (1-2\\varepsilon)^2 e^{2h\\tau}',
    '\\tau_{\\text{phys}} \\le \\tau \\le -\\ln(1-2\\varepsilon)/h',
  ]
  show(['| 公式 |', '| --- |', ...formulas.map((tex) => '| $' + tex + '$ |')].join('\n'))
  await vi.waitFor(() => {
    const annotations = host.querySelectorAll('td .katex annotation')
    expect(Array.from(annotations, (node) => node.textContent)).toEqual(formulas)
  })
  expect(host.querySelector('button, .markdown-math-error')).toBeNull()
})

it('copies the display source, keeping line breaks and TeX escapes', async () => {
  const body = '\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n'
  show('前文\n\\[' + body + '\\]\n后文\n$$x^2$$')
  await vi.waitFor(() => expect(host.querySelectorAll('.katex-display')).toHaveLength(2))
  const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="复制源码"]')
  expect(buttons).toHaveLength(2)
  buttons[0].click()
  expect(copyMarkdownCode).toHaveBeenCalledWith(body, '公式源码已复制')
})

it.each([
  ['$', '$'],
  ['$$', '$$'],
  ['\\(', '\\)'],
  ['\\[', '\\]'],
])(
  'preserves streaming %s until closed, then updates or falls back safely',
  async (open, close) => {
    const escaped = open + '39.3\\% + \\{x\\}'
    show(escaped)
    expect(host.textContent).toBe(escaped)
    const partial = open + '\\frac{1}{2}'
    show(partial)
    expect(host.textContent).toBe(partial)
    expect(host.querySelector('.katex, .markdown-math-error, button')).toBeNull()
    show(partial + close)
    show(open + 'x_1' + close)
    await vi.waitFor(() => expect(host.querySelector('annotation')?.textContent).toBe('x_1'))
    show(open + '\\frac{1' + close)
    await vi.waitFor(() => {
      const error = host.querySelector<HTMLElement>('.markdown-math-error')
      expect(error?.textContent).toBe('\\frac{1')
      expect(error?.title).toContain('KaTeX parse error')
    })
    show(partial + close)
    await vi.waitFor(() => expect(host.querySelector('.katex .mfrac')).not.toBeNull())
    expect(host.querySelector('.markdown-math-error')).toBeNull()
  },
)
