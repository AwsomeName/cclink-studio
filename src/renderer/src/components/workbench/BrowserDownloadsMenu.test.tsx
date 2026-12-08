import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'
import { useToastStore } from '../common/Toast'
import { describeDownload, DownloadActions } from './BrowserDownloadsMenu'

const temp: BrowserDownloadRecord = {
  id: 'download',
  trigger: 'agent',
  retention: 'temporary',
  status: 'completed',
  workspaceKey: null,
  tabId: 'tab',
  sourceUrl: '',
  suggestedFilename: 'file.pdf',
  createdAt: 100,
}
beforeEach(() => vi.stubGlobal('React', React))
afterEach(() => {
  vi.unstubAllGlobals()
  useToastStore.getState().dismiss()
})

it('renders all temporary actions and reports IPC failure through the menu button', async () => {
  const browser = {
    keepDownloadToWorkspace: vi.fn().mockRejectedValue(new Error('请使用「另存为」')),
    saveDownloadAs: vi.fn().mockResolvedValue(null),
    discardDownload: vi.fn().mockResolvedValue({ ...temp, retention: 'discarded' }),
  }
  vi.stubGlobal('window', { cclinkStudio: { browser } })
  expect(describeDownload(temp)).toContain('Agent 临时文件')
  const row = DownloadActions({ download: temp }) as React.ReactElement<{
    children: React.ReactElement<{ children: string; onClick: () => void }>[]
  }>
  const buttons = new Map(
    row.props.children.map((button) => [button.props.children, button.props.onClick]),
  )
  expect([...buttons.keys()]).toEqual(['打开', '在访达中显示', '保留到工作空间', '另存为', '丢弃'])
  for (const label of ['另存为', '丢弃', '保留到工作空间']) buttons.get(label)!()
  await vi.waitFor(() =>
    expect(useBrowserDownloadStore.getState().downloads[temp.id]?.retention).toBe('discarded'),
  )
  for (const action of Object.values(browser)) expect(action).toHaveBeenCalledWith(temp.id)
  await vi.waitFor(() =>
    expect(useToastStore.getState()).toMatchObject({
      type: 'error',
      message: '保留到工作空间失败：请使用「另存为」',
    }),
  )
})

it.each<Partial<BrowserDownloadRecord>>([
  { trigger: 'user', retention: 'kept' },
  { retention: 'kept' },
  { status: 'failed' },
  { status: 'downloading' },
  { fileMissing: true },
  { retention: 'discarded' },
])('omits temporary actions when the record is ineligible (%j)', (overrides) => {
  const markup = renderToStaticMarkup(<DownloadActions download={{ ...temp, ...overrides }} />)
  expect(markup).not.toMatch(/保留到工作空间|另存为|丢弃/)
})
