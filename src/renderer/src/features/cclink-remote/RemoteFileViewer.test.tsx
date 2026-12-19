// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ReadonlyMarkdownDocument } from '../markdown/markdown-document-view'

vi.mock('../../components/workbench/PdfPreview', () => ({ PdfPreview: () => null }))

beforeAll(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('RemoteFileViewer', () => {
  it('renders remote Markdown as safe semantic read-only document content', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await React.act(async () =>
        root.render(
          <ReadonlyMarkdownDocument
            resources={{ resolve: () => null, open: vi.fn(), image: vi.fn() }}
            onSource={vi.fn()}
            title="README.md"
            source={
              '<!-- cclink-document: {"version":1,"resources":"README.assets/manifest.json"} -->\n\n# 标题\n\n这是 **重点**。\n\n| 列 | 值 |\n| --- | --- |\n| A | 1 |\n\n<script>alert(1)</script>'
            }
          />,
        ),
      )
      const html = host.innerHTML
      expect(host.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false')

      expect(html).toContain('role="document"')
      expect(html).toContain('<h1>标题</h1>')
      expect(html).toContain('<strong>重点</strong>')
      expect(host.querySelector('table')).not.toBeNull()
      expect(html).not.toContain('cclink-document')
      expect(html).not.toContain('<script>')
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    } finally {
      await React.act(async () => root.unmount())
    }
  })
})

it('only opens verified documents on click and keeps raw URLs out of the DOM', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const open = vi.fn()
  try {
    await React.act(async () =>
      root.render(
        <ReadonlyMarkdownDocument
          source={'[可用](a.md) [越界](../../b.md) [不可执行](javascript:alert)'}
          title="doc.md"
          resources={{
            resolve: (href) => (href === 'a.md' ? '/repo/a.md' : null),
            open,
            image: vi.fn(),
          }}
          onSource={vi.fn()}
        />,
      ),
    )
    expect(host.querySelector('a[href]')).toBeNull()
    expect(open).not.toHaveBeenCalled()
    for (const link of host.querySelectorAll('a')) link.click()
    expect(open).toHaveBeenCalledExactlyOnceWith('/repo/a.md')
  } finally {
    await React.act(async () => root.unmount())
  }
})
