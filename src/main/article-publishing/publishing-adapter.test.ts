import type { Frame, Page } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { PublishingAdapter, PublishingAdapterRegistry } from './publishing-adapter'
import { PublishingDocumentGenerationTracker } from './publishing-document-generation'

function createFakePage(url: string) {
  const listeners = new Map<string, Array<(frame: Frame) => void>>()
  const mainFrame = { url: () => url } as unknown as Frame
  const page = {
    url: () => url,
    frames: () => [mainFrame],
    on: (event: string, listener: (frame: Frame) => void) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    emitFrameNavigated: (frame: Frame = mainFrame) => {
      for (const listener of listeners.get('framenavigated') ?? []) listener(frame)
    },
  }
  return { page: page as unknown as Page, emitFrameNavigated: page.emitFrameNavigated }
}

describe('PublishingDocumentGenerationTracker & PublishingAdapterRegistry (Step 1a)', () => {
  it('tracks document generation in host without delegating to CSDN adapter', () => {
    const tracker = new PublishingDocumentGenerationTracker()
    const { page, emitFrameNavigated } = createFakePage('https://zhuanlan.zhihu.com/p/123/edit')

    expect(tracker.getGeneration(page)).toBe(0)
    emitFrameNavigated()
    expect(tracker.getGeneration(page)).toBe(1)
    expect(tracker.getGeneration(page)).toBe(1)
  })

  it('allows injecting platform overrides into PublishingAdapterRegistry without prototype spies', async () => {
    const fakeProbe = vi.fn(async () => ({
      adapterId: 'zhihu' as const,
      adapterVersion: 1 as const,
      observedAt: '2026-12-26T00:00:00.000Z',
      url: 'https://zhuanlan.zhihu.com/p/123/edit',
      pageKind: 'editor' as const,
      editor: { recognized: true, bodyTextLength: 10, imageEnumerationComplete: true, images: [] },
      title: { value: '测试' },
      selectors: {},
      saveState: 'saved' as const,
      publishedLinks: [],
    }))
    const registry = new PublishingAdapterRegistry({
      zhihu: {
        probe: fakeProbe,
        probeDraftList: vi.fn(),
        verifyBody: vi.fn(),
      },
    })
    const adapter = new PublishingAdapter(registry)
    const { page, emitFrameNavigated } = createFakePage('https://zhuanlan.zhihu.com/p/123/edit')

    expect(adapter.documentGeneration(page)).toBe(0)
    emitFrameNavigated()
    expect(adapter.documentGeneration(page)).toBe(1)

    const result = await adapter.probe(page)
    expect(fakeProbe).toHaveBeenCalledTimes(1)
    expect(result.adapterId).toBe('zhihu')
  })

  it('resolves adapters by explicit adapterId from PublishingAdapterRegistry', () => {
    const registry = new PublishingAdapterRegistry()
    expect(registry.get('zhihu')).toBeDefined()
    expect(registry.get('toutiao')).toBeDefined()
    expect(registry.get('bilibili')).toBeDefined()
    expect(registry.get('csdn')).toBeDefined()
  })
})
