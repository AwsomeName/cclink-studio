// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import katex from 'katex'
import { renderMarkdownMath } from './markdown-math-render'

it('shares typesetting but never shares mounted DOM or display mode', async () => {
  const render = vi.spyOn(katex, 'render')
  try {
    const [first, second, block] = await Promise.all([
      renderMarkdownMath('x^2', false),
      renderMarkdownMath('x^2', false),
      renderMarkdownMath('x^2', true),
    ])
    expect(render).toHaveBeenCalledTimes(2)
    expect(render).toHaveBeenCalledWith('x^2', expect.any(HTMLElement), {
      trust: false,
      throwOnError: true,
      displayMode: false,
    })
    expect(first.querySelector('.katex-display')).toBeNull()
    expect(block.querySelector('.katex-display')).not.toBeNull()
    first.replaceChildren()
    expect(second.querySelector('.katex')).not.toBeNull()
    expect((await renderMarkdownMath('x^2', false)).querySelector('.katex')).not.toBeNull()
  } finally {
    render.mockRestore()
  }
})

it('keeps unsupported commands inert and reports malformed TeX as text', async () => {
  const unsafe = await renderMarkdownMath(
    '\\href{https://example.org}{x}\\includegraphics{a.png}',
    false,
  )
  expect(unsafe.querySelector('a, img, [href], [src]')).toBeNull()
  const source = '\\frac{1<img src=x>'
  const error = await renderMarkdownMath(source, true)
  expect(error.className).toBe('markdown-math-error')
  expect(error.title).toContain('KaTeX parse error')
  expect(error.textContent).toBe(source)
  expect(error.childElementCount).toBe(0)
})
