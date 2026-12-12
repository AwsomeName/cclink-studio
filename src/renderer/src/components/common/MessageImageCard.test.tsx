import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, afterAll, it, expect, vi } from 'vitest'
import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import { MessageImageCard } from './MessageImageCard'
import type { BrowserDownloadsById } from '../../stores/browser-download-store'

const projection = vi.hoisted(() => ({ downloads: {} as BrowserDownloadsById }))
vi.mock('../../stores/browser-download-store', () => ({
  useBrowserDownloadStore: (select: (state: typeof projection) => unknown) => select(projection),
}))
beforeAll(() => vi.stubGlobal('React', React))
afterAll(() => vi.unstubAllGlobals())

const src = 'https://example.test/image'
const record: BrowserDownloadRecord = {
  id: 'id',
  sourceUrl: src,
  workspaceKey: '/ws',
  savedPath: '/Downloads/photo.webp',
  retention: 'kept',
  status: 'completed',
  tabId: 'tab',
  trigger: 'user',
  suggestedFilename: 'photo.webp',
  createdAt: 0,
}
function render(records: BrowserDownloadsById, source = src) {
  projection.downloads = records
  return renderToStaticMarkup(
    <MessageImageCard src={source} title="已保存只是 Agent 的说法" workspaceKey="/ws" />,
  )
}
it('shows an online placeholder even when text claims success or another workspace saved it', () => {
  const html = render({ id: { ...record, workspaceKey: '/other' } })
  expect(html).toContain('未保存 · 在线链接')
  expect(html).toContain('example.test')
  expect(html).toContain('保存图片')
  expect(html).not.toMatch(/<img|在 Finder 中显示|复制路径/)
})
it('shows the kept path, bitmap and path actions for a completed download', () => {
  for (const src of [record.sourceUrl, record.savedPath!]) {
    const html = render({ id: record }, src)
    expect(html).toContain('>已保存<')
    expect(html).toContain('/Downloads/photo.webp')
    expect(html).toContain('在 Finder 中显示')
    expect(html).toContain('复制路径')
  }
})
it('offers recovery when the file is missing and hides stale actions', () => {
  const html = render({ id: { ...record, fileMissing: true } })
  expect(html).toContain('文件已移动或删除')
  expect(html).toContain('重新保存')
  expect(html).not.toMatch(/在 Finder 中显示|复制路径/)
})
it('treats a workspace-relative, percent-encoded image as a local file to open in a tab', () => {
  const html = render({}, '%E4%B8%AA%E4%BA%BA/2026-12-12%20%E4%BB%8E%20AI%20%E7%9C%BC%E9%95%9C.png')
  expect(html).toContain('本地图片')
  expect(html).toContain('/ws/个人/2026-12-12 从 AI 眼镜.png')
  expect(html).toContain('在标签页打开')
  expect(html).not.toContain('未找到已登记的本地图片')
})
it('keeps non-image local links as unregistered placeholders', () => {
  const html = render({}, 'notes/plan.md')
  expect(html).toContain('未找到已登记的本地图片')
  expect(html).not.toContain('在标签页打开')
})
