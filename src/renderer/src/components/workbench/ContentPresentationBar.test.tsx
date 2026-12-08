import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../types'
import { ContentPresentationBar } from './ContentPresentationBar'

beforeEach(() => {
  vi.stubGlobal('React', React)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const makeTab = (type: Tab['type'], filePath?: string): Tab => ({
  id: 'tab-1',
  type,
  filePath,
  icon: '▧',
  title: filePath?.split('/').pop() ?? 'untitled',
})

describe('ContentPresentationBar', () => {
  it('does not render when contentPresentation has fewer than 2 options (circuit, code, model, preview)', () => {
    expect(
      renderToStaticMarkup(
        <ContentPresentationBar tab={makeTab('file-preview', '/a/power_audio.SchDoc')} />,
      ),
    ).toBe('')
    expect(
      renderToStaticMarkup(
        <ContentPresentationBar tab={makeTab('file-preview', '/a/board.PcbDoc')} />,
      ),
    ).toBe('')
    expect(
      renderToStaticMarkup(
        <ContentPresentationBar tab={makeTab('file-preview', '/a/amp.kicad_sch')} />,
      ),
    ).toBe('')
    expect(
      renderToStaticMarkup(
        <ContentPresentationBar tab={makeTab('file-preview', '/a/amp.kicad_pcb')} />,
      ),
    ).toBe('')
    expect(renderToStaticMarkup(<ContentPresentationBar tab={makeTab('hardware-gerber')} />)).toBe(
      '',
    )
    expect(
      renderToStaticMarkup(<ContentPresentationBar tab={makeTab('editor', '/a/index.ts')} />),
    ).toBe('')
    expect(
      renderToStaticMarkup(<ContentPresentationBar tab={makeTab('model', '/a/case.stl')} />),
    ).toBe('')
    expect(
      renderToStaticMarkup(<ContentPresentationBar tab={makeTab('file-preview', '/a/spec.pdf')} />),
    ).toBe('')
  })

  it('keeps rendering the two-option open-as bar for local HTML source editor tabs', () => {
    const markup = renderToStaticMarkup(
      <ContentPresentationBar tab={makeTab('editor', '/a/index.html')} />,
    )

    expect(markup).toContain('aria-label="当前内容版面"')
    expect(markup).toContain('aria-label="打开方式"')
    expect(markup).toContain('HTML 源码')
    expect(markup).toContain('网页预览')
    expect(markup).not.toContain('disabled=""')
  })
})
