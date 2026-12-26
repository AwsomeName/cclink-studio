import type { Frame, Page } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import {
  bindPublishingAdapter,
  PublishingAdapter,
  PublishingAdapterRegistry,
} from './publishing-adapter'
import { PublishingDocumentGenerationTracker } from './publishing-document-generation'

function createFakePage(url: string) {
  const listeners = new Map<string, Array<(frame: Frame) => void>>()
  const mainFrame = { url: () => url } as unknown as Frame
  const evaluate = vi.fn(() => {
    throw new Error(`evaluate must not be called on unrecognized page: ${url}`)
  })
  const page = {
    url: () => url,
    frames: () => [mainFrame],
    evaluate,
    on: (event: string, listener: (frame: Frame) => void) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    emitFrameNavigated: (frame: Frame = mainFrame) => {
      for (const listener of listeners.get('framenavigated') ?? []) listener(frame)
    },
  }
  return {
    page: page as unknown as Page,
    evaluate,
    emitFrameNavigated: page.emitFrameNavigated,
  }
}

describe('PublishingDocumentGenerationTracker & PublishingAdapterRegistry (Step 1a/1b)', () => {
  it('tracks document generation in host without delegating to CSDN adapter', () => {
    const tracker = new PublishingDocumentGenerationTracker()
    const { page, emitFrameNavigated } = createFakePage('https://zhuanlan.zhihu.com/p/123/edit')

    expect(tracker.getGeneration(page)).toBe(0)
    emitFrameNavigated()
    expect(tracker.getGeneration(page)).toBe(1)
    expect(tracker.getGeneration(page)).toBe(1)
  })

  it('invalidates observations on editor frame reload/detach, but ignores unrelated AI Chat iframe navigation', () => {
    const url = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const editor = { url: () => url }
    const ai = { url: () => 'https://app-blog.csdn.net/csdn/aiChatNew' }
    const listeners: Record<string, (frame: unknown) => void> = {}
    const page = {
      url: () => url,
      frames: () => [editor, ai],
      on: (name: string, fn: (frame: unknown) => void) => {
        listeners[name] = fn
      },
    }
    const tracker = new PublishingDocumentGenerationTracker()
    expect(tracker.getGeneration(page as never)).toBe(0)
    listeners.framenavigated(ai)
    expect(tracker.getGeneration(page as never)).toBe(0)
    listeners.framenavigated(editor)
    expect(tracker.getGeneration(page as never)).toBe(1)
    listeners.framedetached(editor)
    expect(tracker.getGeneration(page as never)).toBe(2)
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

    const result = await adapter.probe(page, undefined, undefined, [], 'zhihu')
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

  it('returns unsupported without falling back to CSDN or throwing on login redirects and unknown URLs', async () => {
    const csdnProbe = vi.fn()
    const weiboProbe = vi.fn()
    const registry = new PublishingAdapterRegistry({
      csdn: { probe: csdnProbe, probeDraftList: vi.fn(), verifyBody: vi.fn() },
      weibo: { probe: weiboProbe, probeDraftList: vi.fn(), verifyBody: vi.fn() },
    })
    const adapter = new PublishingAdapter(registry)

    const redirectCases: Array<{
      url: string
      taskAdapterId: 'weibo' | 'bilibili' | 'toutiao' | 'csdn' | 'zhihu'
    }> = [
      { url: 'https://passport.weibo.com/signin/signin', taskAdapterId: 'weibo' },
      { url: 'https://passport.bilibili.com/login', taskAdapterId: 'bilibili' },
      { url: 'https://sso.toutiao.com/login/', taskAdapterId: 'toutiao' },
      { url: 'https://passport.csdn.net/login', taskAdapterId: 'csdn' },
      { url: 'https://open.weixin.qq.com/connect/qrconnect', taskAdapterId: 'zhihu' },
      { url: 'about:blank', taskAdapterId: 'zhihu' },
    ]

    for (const { url, taskAdapterId } of redirectCases) {
      const { page, evaluate } = createFakePage(url)
      expect(registry.resolvePlatformIdForPage(page)).toBeNull()

      const bound = bindPublishingAdapter(adapter, taskAdapterId)
      const probe = await bound.probe(page)
      expect(probe.pageKind).toBe('unsupported')
      expect(probe.adapterId).toBe(taskAdapterId)
      expect(probe.url).toBe(url)
      expect(probe.editor.recognized).toBe(false)

      const draftList = await bound.probeDraftList(page)
      expect(draftList.pageSupported).toBe(false)
      expect(draftList.candidates).toEqual([])
      expect(draftList.adapterId).toBe(taskAdapterId)

      const body = await bound.verifyBody(page, '<p>测试</p>')
      expect(body.matches).toBe(false)
      expect(body.textMatches).toBe(false)

      // Unbound legacy call must also return unknown/unsupported instead of falling back to CSDN
      const unboundProbe = await adapter.probe(page)
      expect(unboundProbe.adapterId).toBe('unknown')
      expect(unboundProbe.pageKind).toBe('unsupported')

      expect(evaluate).not.toHaveBeenCalled()
    }

    expect(csdnProbe).not.toHaveBeenCalled()
    expect(weiboProbe).not.toHaveBeenCalled()
  })

  it('reports cross-platform mismatch cleanly without running the foreign platform adapter', async () => {
    const csdnProbe = vi.fn()
    const zhihuProbe = vi.fn()
    const registry = new PublishingAdapterRegistry({
      csdn: { probe: csdnProbe, probeDraftList: vi.fn(), verifyBody: vi.fn() },
      zhihu: { probe: zhihuProbe, probeDraftList: vi.fn(), verifyBody: vi.fn() },
    })
    const adapter = new PublishingAdapter(registry)
    const { page } = createFakePage('https://mp.csdn.net/mp_blog/creation/editor/123')

    const boundZhihu = bindPublishingAdapter(adapter, 'zhihu')
    const probe = await boundZhihu.probe(page)
    expect(probe.adapterId).toBe('csdn')
    expect(probe.pageKind).toBe('unsupported')
    expect(csdnProbe).not.toHaveBeenCalled()
    expect(zhihuProbe).not.toHaveBeenCalled()
  })
})
