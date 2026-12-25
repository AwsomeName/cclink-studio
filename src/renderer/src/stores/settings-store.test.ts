import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { APP_ZOOM_LEVEL_MAX } from '@shared/settings-constants'
import {
  stepAppZoomLevel,
  stepEditorFontSize,
  updateAppZoomLevel,
  updateEditorFontSize,
  useSettingsStore,
} from './settings-store'

afterEach(() => {
  vi.unstubAllGlobals()
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, error: null })
})

function stubSet(fail?: (level: number) => boolean) {
  const calls: number[] = []
  const set = vi.fn(async (partial: { appZoomLevel: number }) => {
    calls.push(partial.appZoomLevel)
    // 让出若干微任务模拟 IPC 异步返回，不引入真实延时
    for (let i = 0; i < 3; i++) await Promise.resolve()
    if (fail?.(partial.appZoomLevel)) return { success: false, error: '写入失败' }
    return {
      success: true,
      settings: { ...useSettingsStore.getState().settings, appZoomLevel: partial.appZoomLevel },
    }
  })
  vi.stubGlobal('window', { cclinkStudio: { settings: { set } } })
  return calls
}

it('连续放大在上一次写入返回前也逐级累加', async () => {
  const calls = stubSet()
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, appZoomLevel: 0 } })
  await Promise.all([stepAppZoomLevel(1), stepAppZoomLevel(1), stepAppZoomLevel(1)])
  expect(calls).toEqual([0.5, 1, 1.5])
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(1.5)
})

it('步进与恢复 100% 交错时以最后一次操作为准，并夹紧上限', async () => {
  stubSet()
  useSettingsStore.setState({
    settings: { ...DEFAULT_SETTINGS, appZoomLevel: APP_ZOOM_LEVEL_MAX - 0.5 },
  })
  await Promise.all([stepAppZoomLevel(1), stepAppZoomLevel(1), updateAppZoomLevel(0)])
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(0)
  await Promise.all([stepAppZoomLevel(-1), stepAppZoomLevel(1)])
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(0)
})

it('写入失败后下一次步进基于已确认的值', async () => {
  const calls = stubSet((level) => level === 0.5)
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, appZoomLevel: 0 } })
  await expect(stepAppZoomLevel(1)).rejects.toThrow('写入失败')
  stubSet()
  await stepAppZoomLevel(-1)
  expect(calls).toEqual([0.5])
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(-0.5)
})

it('放大失败时，已经排队的缩小仍从上一次成功的值开始', async () => {
  const calls = stubSet((level) => level === 0.5)
  const results = await Promise.allSettled([stepAppZoomLevel(1), stepAppZoomLevel(-1)])
  expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled'])
  expect(calls).toEqual([0.5, -0.5])
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(-0.5)
})

it('连续放大到上限后夹紧，不越界', async () => {
  const calls = stubSet()
  useSettingsStore.setState({
    settings: { ...DEFAULT_SETTINGS, appZoomLevel: APP_ZOOM_LEVEL_MAX - 0.5 },
  })
  await Promise.all([stepAppZoomLevel(1), stepAppZoomLevel(1), stepAppZoomLevel(1)])
  expect(calls).toEqual([APP_ZOOM_LEVEL_MAX, APP_ZOOM_LEVEL_MAX, APP_ZOOM_LEVEL_MAX])
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(APP_ZOOM_LEVEL_MAX)
  await updateAppZoomLevel(APP_ZOOM_LEVEL_MAX + 10)
  expect(useSettingsStore.getState().settings.appZoomLevel).toBe(APP_ZOOM_LEVEL_MAX)
})

describe('编辑器字号', () => {
  function stubFontSize(initial: number, fail?: (size: number) => boolean) {
    const calls: number[] = []
    const set = vi.fn(async ({ editorFontSize }: { editorFontSize: number }) => {
      calls.push(editorFontSize)
      for (let i = 0; i < 3; i++) await Promise.resolve()
      if (fail?.(editorFontSize)) return { success: false, error: '写入失败' }
      return {
        success: true,
        settings: { ...useSettingsStore.getState().settings, editorFontSize },
      }
    })
    vi.stubGlobal('window', { cclinkStudio: { settings: { set } } })
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, editorFontSize: initial } })
    return calls
  }

  it('连续步进不丢步，恢复 14px 与步进共用队列', async () => {
    const calls = stubFontSize(14)
    await Promise.all([
      stepEditorFontSize(1),
      stepEditorFontSize(1),
      stepEditorFontSize(1),
      updateEditorFontSize(14),
      stepEditorFontSize(-1),
    ])
    expect(calls).toEqual([15, 16, 17, 14, 13])
  })

  it.each(['resetSetting', 'resetSettings'] as const)(
    '%s 排在已点击的步进之后，不会被旧步进覆盖',
    async (action) => {
      const calls = stubFontSize(14)
      const reset = vi.fn(async () => {
        calls.push(0)
        return { success: true, settings: { ...DEFAULT_SETTINGS } }
      })
      Object.assign(window.cclinkStudio.settings, { reset, resetKey: reset })
      await Promise.all([
        stepEditorFontSize(1),
        stepEditorFontSize(1),
        stepEditorFontSize(1),
        useSettingsStore.getState()[action]('editorFontSize'),
      ])
      expect(calls).toEqual([15, 16, 17, 0])
      expect(useSettingsStore.getState().settings.editorFontSize).toBe(14)
      await stepEditorFontSize(1)
      expect(calls.at(-1)).toBe(15)
    },
  )

  it('某一步失败后，排队的步进仍从已确认的值开始', async () => {
    let failed = false
    const calls = stubFontSize(14, () => !failed && (failed = true))
    const results = await Promise.allSettled([stepEditorFontSize(1), stepEditorFontSize(1)])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled'])
    expect(calls).toEqual([15, 15])
  })

  it.each([
    [40, -1, 24],
    [6, 1, 11],
    [24, 1, 24],
    [11, -1, 11],
  ] as const)('%ipx 步进 %i 后为 %ipx', async (initial, direction, expected) => {
    const calls = stubFontSize(initial)
    await stepEditorFontSize(direction)
    expect(calls).toEqual([expected])
  })
})
