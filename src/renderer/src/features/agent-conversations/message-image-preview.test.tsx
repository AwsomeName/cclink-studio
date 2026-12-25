// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageImageTabView } from '../../components/workbench/MessageImageTabView'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { MessageImagePreview } from './message-image-preview'

const gifDataUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

describe('MessageImagePreview', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path: '/proj' },
    })
    useTabStore.setState({ tabs: [], activeTabId: null, tabScope: undefined })
    useAppPageStore.setState({ page: 'workbench' })
    useUIStore.setState({ agentPanelMode: 'right', agentPanelModeSource: 'user' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('retries a failed read once the message is projected again, and not after success', async () => {
    const readMessageImage = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'evicted' })
      .mockResolvedValue({ success: true, dataUrl: gifDataUrl })
    vi.stubGlobal('cclinkStudio', { agent: { readMessageImage } })
    const resource = () => ({
      id: 'r',
      kind: 'image' as const,
      label: '图片 1',
      ref: { type: 'image' as const, imageAssetId: 'a.gif' },
    })
    const host = document.createElement('div')
    const root = createRoot(host)
    const render = (value: ReturnType<typeof resource>) =>
      act(async () => root.render(<MessageImagePreview resource={value} conversationId="s" />))
    try {
      const first = resource()
      await render(first)
      await render(first)
      expect(readMessageImage).toHaveBeenCalledTimes(1)
      expect(host.querySelector('img')).toBeNull()
      await render(resource())
      expect(host.querySelector('img')?.getAttribute('src')).toBe(gifDataUrl)
      await render(resource())
      expect(readMessageImage).toHaveBeenCalledTimes(2)
    } finally {
      act(() => root.unmount())
    }
  })

  it('opens a deduplicated workbench tab and shifts center chat to right on click', async () => {
    useUIStore.setState({ agentPanelMode: 'center', agentPanelModeSource: 'user' })
    const resource = {
      id: 'img-1',
      kind: 'image' as const,
      label: '截图.png',
      previewDataUrl: gifDataUrl,
      ref: { type: 'image' as const, imageAssetId: 'asset-1' },
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(<MessageImagePreview resource={resource} conversationId="conv-1" />),
      )
      const button = host.querySelector<HTMLButtonElement>('.message-image-open')!
      await act(async () => button.click())

      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(useTabStore.getState().tabs).toHaveLength(1)
      const firstTab = useTabStore.getState().getActiveTab()!
      expect(firstTab.type).toBe('file-preview')
      expect(firstTab.title).toBe('截图.png')
      expect(firstTab.messageImage).toEqual({
        conversationId: 'conv-1',
        imageKey: 'conv-1:asset-1',
        assetId: 'asset-1',
        dataUrl: gifDataUrl,
        name: '截图.png',
      })

      // Opening another tab then clicking the same message image reactivates the existing tab.
      useTabStore.getState().openTab({
        type: 'editor',
        title: 'notes.md',
        icon: '📝',
        filePath: '/proj/notes.md',
      })
      expect(useTabStore.getState().activeTabId).not.toBe(firstTab.id)
      await act(async () => button.click())
      expect(useTabStore.getState().tabs).toHaveLength(2)
      expect(useTabStore.getState().activeTabId).toBe(firstTab.id)
    } finally {
      act(() => root.unmount())
    }
  })

  it('renders MessageImageTabView using the shared image viewer and reloads persisted assets', async () => {
    const readMessageImage = vi.fn().mockResolvedValue({ success: true, dataUrl: gifDataUrl })
    vi.stubGlobal('cclinkStudio', { agent: { readMessageImage } })
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          <MessageImageTabView
            tabId="tab-1"
            workspaceKey="/proj"
            messageImage={{
              conversationId: 'conv-1',
              imageKey: 'conv-1:asset-1',
              assetId: 'asset-1',
              name: '图片 1',
            }}
          />,
        ),
      )
      expect(readMessageImage).toHaveBeenCalledWith('conv-1', 'asset-1')
      const img = host.querySelector<HTMLImageElement>(
        '.file-preview.image .file-preview-image-stage img',
      )
      expect(img?.getAttribute('src')).toBe(gifDataUrl)
      expect(host.querySelector('[aria-label="复制图片"]')).not.toBeNull()
      expect(host.querySelector('[aria-label="复制路径"]')).toBeNull()
      expect(host.querySelector('[aria-label="在 Finder 中显示"]')).toBeNull()
      expect(host.querySelector('[aria-label="系统打开"]')).toBeNull()

      const zoomIn = host.querySelector<HTMLButtonElement>('button[title="放大"]')!
      await act(async () => zoomIn.click())
      expect(host.querySelector('button[title="适应窗口"]')?.textContent).toBe('125%')

      // Re-rendering with a cloned messageImage object should not re-fetch via IPC,
      // and a renamed Tab title should reflect in the preview bar.
      await act(async () =>
        root.render(
          <MessageImageTabView
            tabId="tab-1"
            workspaceKey="/proj"
            title="重命名后的图片"
            messageImage={{
              conversationId: 'conv-1',
              imageKey: 'conv-1:asset-1',
              assetId: 'asset-1',
              name: '图片 1',
            }}
          />,
        ),
      )
      expect(readMessageImage).toHaveBeenCalledTimes(1)
      expect(host.querySelector('.page-bar-text')?.textContent).toBe('重命名后的图片')
    } finally {
      act(() => root.unmount())
    }
  })
})
