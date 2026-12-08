import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityBar } from './ActivityBar'

const countFixture = vi.hoisted(() => ({ value: 0 }))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: () => [countFixture.value, () => {}],
}))
beforeEach(() => {
  countFixture.value = 0
})

describe('ActivityBar', () => {
  it.each([
    [0, null],
    [1, '1'],
    [99, '99'],
    [100, '99+'],
  ] as const)('renders scheduled count %s with its queued/running meaning', (count, expected) => {
    countFixture.value = count
    const markup = renderToStaticMarkup(createElement(ActivityBar))
    if (expected === null) expect(markup).not.toContain('class="activity-bar-badge"')
    else {
      expect(markup).toContain('class="activity-bar-badge" role="status"')
      expect(markup).toContain(`aria-label="${count} 个任务排队或运行中">${expected}</span>`)
    }
  })
  it('keeps project tools separate from Studio navigation and settings', () => {
    const markup = renderToStaticMarkup(createElement(ActivityBar))
    expect(markup).toContain('aria-label="项目功能"')
    expect(markup).toContain('aria-label="工具"')
    for (const label of [
      '文件',
      '交办',
      'Bot',
      '浏览器',
      'Terminal',
      '网页事务',
      '定时调度',
      '数据源',
      '网站与账号',
    ])
      expect(markup).toContain(`title="${label}"`)
    expect(markup).toContain('项目首页</button>')
    expect(markup.indexOf('title="Bot"')).toBeGreaterThan(markup.indexOf('title="交办"'))
    expect(markup).not.toContain('通讯录')
    expect(markup).not.toContain('项目设置')
    // 文章发布、视频创作、硬件生产 are 工作模式 entries now, and only local projects have them.
    for (const label of [
      '文章发布',
      '视频创作',
      '硬件生产',
      '短工作',
      '长期任务',
      '事务"',
      '定时任务',
    ])
      expect(markup).not.toContain(`aria-label="${label}`)
    expect(markup).not.toContain('title="角色"')
    for (const label of ['公司经营', '公司账目', 'CCLink 远程', 'Studio 设置'])
      expect(markup).not.toContain(`title="${label}"`)
  })
})
