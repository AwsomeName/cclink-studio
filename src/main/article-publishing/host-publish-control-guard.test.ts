import type { Page } from 'playwright-core'
import { describe, expect, it } from 'vitest'
import {
  isFinalPublishControl,
  verifyHostPublishControl,
  type LiveActivationControl,
} from './host-publish-control-guard'
import { JUEJIN_SETTINGS_ENTRY } from './juejin-settings-entry'

function createMockPage(options: {
  url?: string
  control?: LiveActivationControl | null
  count?: number
  visible?: boolean
  throwOnRead?: boolean
  juejinSettingsEntryValid?: boolean
}): Page {
  const url = options.url ?? 'https://zhuanlan.zhihu.com/p/123456/edit'
  return {
    url: () => url,
    evaluate: async () => {
      if (options.throwOnRead) throw new Error('DOM read failed')
      return options.control ?? null
    },
    locator: () => ({
      count: async () => options.count ?? 1,
      isVisible: async () => options.visible ?? true,
      evaluate: async (fn: (el: unknown) => unknown) => {
        if (options.throwOnRead) throw new Error('locator evaluate failed')
        // Distinguish isJuejinSettingsEntry's evaluate vs readLiveActivationControl's evaluate
        const src = fn.toString()
        if (src.includes('.CodeMirror') && src.includes('确定并发布')) {
          return options.juejinSettingsEntryValid ?? false
        }
        return options.control ?? null
      },
    }),
  } as unknown as Page
}

describe('host-publish-control-guard (Step 2a)', () => {
  it('matches exact final publish labels without falsely matching 发布设置', () => {
    expect(isFinalPublishControl({ label: '发布', type: 'button', role: 'button' })).toBe(true)
    expect(isFinalPublishControl({ label: '确定并发布', type: 'button', role: 'button' })).toBe(
      true,
    )
    expect(isFinalPublishControl({ label: '确认并发送', type: 'button', role: 'button' })).toBe(
      true,
    )
    expect(isFinalPublishControl({ label: '立即发布', type: 'button', role: 'button' })).toBe(true)
    expect(isFinalPublishControl({ label: '发\u200b布', type: 'button', role: 'button' })).toBe(
      true,
    )
    expect(isFinalPublishControl({ label: '', type: 'submit', role: '' })).toBe(true)

    expect(isFinalPublishControl({ label: '发布设置', type: 'button', role: 'button' })).toBe(false)
    expect(isFinalPublishControl({ label: '发布文章设置', type: 'button', role: 'button' })).toBe(
      false,
    )
    expect(isFinalPublishControl({ label: '保存草稿', type: 'submit', role: 'button' })).toBe(false)
    expect(isFinalPublishControl({ label: '', type: 'text', role: 'textbox' })).toBe(false)
  })

  it('rejects a final publish button mislabeled by an adapter as non-publish (openPublishSettings/save/other)', async () => {
    const page = createMockPage({
      control: { label: '发布', type: 'button', role: 'button' },
    })

    const res = await verifyHostPublishControl({
      adapterId: 'zhihu',
      currentStepId: 'fill-fields',
      semanticControl: null,
      actionType: 'click',
      params: { selector: '#fake-settings-btn' },
      page,
    })
    expect(res.kind).toBe('reject')
    if (res.kind === 'reject') expect(res.reason).toContain('宿主独立复核拦截')

    const mislabeledSave = await verifyHostPublishControl({
      adapterId: 'csdn',
      currentStepId: 'save-draft',
      semanticControl: 'save-draft',
      actionType: 'click',
      params: { selector: '#real-publish-btn' },
      page: createMockPage({
        url: 'https://mp.csdn.net/mp_blog/creation/editor/123',
        control: { label: '发布文章', type: 'button', role: 'button' },
      }),
    })
    expect(mislabeledSave.kind).toBe('reject')
  })

  it('allows a real publish button only when labeled publish AND in publish step', async () => {
    const page = createMockPage({
      control: { label: '发布', type: 'button', role: 'button' },
    })

    const allowed = await verifyHostPublishControl({
      adapterId: 'zhihu',
      currentStepId: 'publish',
      semanticControl: 'publish',
      actionType: 'click',
      params: { selector: '#publish' },
      page,
    })
    expect(allowed).toMatchObject({ kind: 'pass', finalPublish: true })

    const wrongStep = await verifyHostPublishControl({
      adapterId: 'zhihu',
      currentStepId: 'fill-fields',
      semanticControl: 'publish',
      actionType: 'click',
      params: { selector: '#publish' },
      page,
    })
    expect(wrongStep).toMatchObject({
      kind: 'reject',
      reason: '发布控件与当前文章发布检查点不一致',
    })
  })

  it('allows Juejin settings entry ONLY when selector matches host constant AND live page check passes', async () => {
    const validJuejinPage = createMockPage({
      url: 'https://juejin.cn/editor/drafts/12345',
      control: { label: '发布', type: 'button', role: 'button' },
      juejinSettingsEntryValid: true,
    })

    const ok = await verifyHostPublishControl({
      adapterId: 'juejin',
      currentStepId: 'fill-fields',
      semanticControl: null,
      actionType: 'click',
      params: { selector: JUEJIN_SETTINGS_ENTRY },
      page: validJuejinPage,
    })
    expect(ok.kind).toBe('host-exception')

    // Disguised selector (not host constant) must be rejected even on Juejin
    const badSelector = await verifyHostPublishControl({
      adapterId: 'juejin',
      currentStepId: 'fill-fields',
      semanticControl: null,
      actionType: 'click',
      params: { selector: 'button.confirm-btn' },
      page: validJuejinPage,
    })
    expect(badSelector.kind).toBe('reject')

    // Real final "确定并发布" or open panel where isJuejinSettingsEntry returns false must be rejected
    const panelOpenPage = createMockPage({
      url: 'https://juejin.cn/editor/drafts/12345',
      control: { label: '确定并发布', type: 'button', role: 'button' },
      juejinSettingsEntryValid: false,
    })
    const disguisedConfirm = await verifyHostPublishControl({
      adapterId: 'juejin',
      currentStepId: 'fill-fields',
      semanticControl: null,
      actionType: 'click',
      params: { selector: JUEJIN_SETTINGS_ENTRY },
      page: panelOpenPage,
    })
    expect(disguisedConfirm.kind).toBe('reject')

    // Press Enter on Juejin settings entry is NOT exempted (click only)
    const enterOnJuejin = await verifyHostPublishControl({
      adapterId: 'juejin',
      currentStepId: 'fill-fields',
      semanticControl: null,
      actionType: 'press',
      params: { selector: JUEJIN_SETTINGS_ENTRY, key: 'Enter' },
      page: validJuejinPage,
    })
    expect(enterOnJuejin.kind).toBe('reject')
  })

  it('intercepts press Enter and pressKey Enter on final publish controls, ignores non-Enter press', async () => {
    const page = createMockPage({
      control: { label: '确认并发送', type: 'button', role: 'button' },
    })

    expect(
      (
        await verifyHostPublishControl({
          adapterId: 'bilibili',
          currentStepId: 'fill-body',
          semanticControl: null,
          actionType: 'press',
          params: { selector: '#btn', key: 'Enter' },
          page,
        })
      ).kind,
    ).toBe('reject')

    expect(
      (
        await verifyHostPublishControl({
          adapterId: 'bilibili',
          currentStepId: 'fill-body',
          semanticControl: null,
          actionType: 'pressKey',
          params: { key: 'Enter' },
          page,
        })
      ).kind,
    ).toBe('reject')

    expect(
      (
        await verifyHostPublishControl({
          adapterId: 'csdn',
          currentStepId: 'fill-fields',
          semanticControl: null,
          actionType: 'press',
          params: { selector: '#cat', key: 'Tab' },
          page,
        })
      ).kind,
    ).toBe('not-applicable')
  })

  it('fails closed (rejects) when target control cannot be read or is not unique/visible', async () => {
    const unreadable = await verifyHostPublishControl({
      adapterId: 'zhihu',
      currentStepId: 'publish',
      semanticControl: 'publish',
      actionType: 'click',
      params: { selector: '#publish' },
      page: createMockPage({ throwOnRead: true }),
    })
    expect(unreadable.kind).toBe('reject')

    const hidden = await verifyHostPublishControl({
      adapterId: 'zhihu',
      currentStepId: 'publish',
      semanticControl: 'publish',
      actionType: 'click',
      params: { selector: '#publish' },
      page: createMockPage({
        control: { label: '发布', type: 'button', role: 'button' },
        visible: false,
      }),
    })
    expect(hidden.kind).toBe('reject')

    const noActiveElement = await verifyHostPublishControl({
      adapterId: 'zhihu',
      currentStepId: 'publish',
      semanticControl: null,
      actionType: 'pressKey',
      params: { key: 'Enter' },
      page: createMockPage({ control: null }),
    })
    expect(noActiveElement.kind).toBe('reject')
  })
})
