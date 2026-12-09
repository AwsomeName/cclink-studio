import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OtherSessionCounts, OtherSessionUpdates } from './other-session-updates'

function renderCounts(value: React.ContextType<typeof OtherSessionCounts>): string {
  return renderToStaticMarkup(
    <OtherSessionCounts.Provider value={value}>
      <OtherSessionUpdates />
    </OtherSessionCounts.Provider>,
  )
}

beforeAll(() => {
  vi.stubGlobal('React', React)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('OtherSessionUpdates', () => {
  it('renders a single-status semantic capsule when only one background status is active', () => {
    const html = renderCounts([{ label: '新完成', count: 2 }])
    expect(html).toContain('agent-other-updates is-single')
    expect(html).toContain('aria-label="新完成 2"')
    expect(html).toContain('<span class="agent-update-label">新完成</span>')
    expect(html).toContain('<span class="agent-update-short">完成</span>')
    expect(html).toContain('class="agent-header-vdiv"')
  })

  it('renders independent segmented buttons in priority order when multiple statuses exist', () => {
    const html = renderCounts([
      { label: '待确认', count: 1 },
      { label: '运行中', count: 1 },
      { label: '新完成', count: 2 },
    ])
    expect(html).toContain('agent-other-updates is-segmented')
    const labels = [...html.matchAll(/aria-label="([^"]+)"/gu)]
      .map((match) => match[1])
      .filter((label) => label !== '其他项目会话动态')
    expect(labels).toEqual(['待确认 1', '运行中 1', '新完成 2'])
    expect(html.match(/<button\b/gu)).toHaveLength(3)
    expect(html).toContain('data-status="待确认"')
  })

  it('omits both the capsule and divider for an empty projection', () => {
    expect(renderCounts([])).toBe('')
  })
})
