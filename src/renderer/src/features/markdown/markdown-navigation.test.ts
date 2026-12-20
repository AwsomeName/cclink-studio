import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMountedResource } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import {
  MARKDOWN_REVEAL_RANGE_EVENT,
  openFileRangeResource,
  resolveMarkdownRevealRange,
  type MarkdownRevealRange,
} from './markdown-navigation'

describe('openFileRangeResource', () => {
  beforeEach(() => {
    useTabStore.setState({
      tabs: [
        {
          id: 'virtual-note',
          type: 'editor',
          title: '未命名.md',
          icon: '📄',
          initialContent: '# 草稿',
        },
      ],
      activeTabId: null,
    })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
  })

  it('activates an unsaved markdown tab and dispatches its line range by tabId', () => {
    const eventTarget = new EventTarget()
    vi.stubGlobal('window', eventTarget)
    let detail: MarkdownRevealRange | undefined
    eventTarget.addEventListener(MARKDOWN_REVEAL_RANGE_EVENT, (event) => {
      detail = (event as CustomEvent<MarkdownRevealRange>).detail
    })

    openFileRangeResource(virtualRangeResource())

    expect(useTabStore.getState().activeTabId).toBe('virtual-note')
    expect(detail).toEqual({
      filePath: undefined,
      tabId: 'virtual-note',
      startLine: 2,
      endLine: 4,
      startColumn: 1,
      endColumn: 8,
      sourceSnapshot: '草稿内容',
    })
  })
})

function virtualRangeResource(): AgentMountedResource {
  return {
    id: 'file-range:virtual-note:2:4',
    kind: 'file-range',
    label: '未命名.md:L2-L4',
    ref: {
      type: 'file-range',
      tabId: 'virtual-note',
      format: 'markdown',
      startLine: 2,
      endLine: 4,
      startColumn: 1,
      endColumn: 8,
      selectedText: '草稿内容',
      sourceSnapshot: '草稿内容',
    },
  }
}

it('checks snapshots and columns against the visible source after a metadata header', () => {
  const md = '首段\r\n\r\n第二段'
  const range = { startLine: 5, endLine: 5, sourceSnapshot: '第二段' }
  expect(resolveMarkdownRevealRange(md, range, 2)).toEqual({ first: 1, last: 1, partial: false })
  expect(resolveMarkdownRevealRange(md, { ...range, endLine: 10 }, 2)).toBeNull()
  expect(resolveMarkdownRevealRange(md, { ...range, sourceSnapshot: '旧段落' }, 2)).toBeNull()
  expect(
    resolveMarkdownRevealRange(
      md,
      { ...range, sourceSnapshot: '二', startColumn: 2, endColumn: 3 },
      2,
    ),
  ).toEqual({ first: 1, last: 1, partial: true })
})
