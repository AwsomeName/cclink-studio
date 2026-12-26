// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings-constants'
import type { VoiceStatus } from '@shared/voice-input'
import { VoiceInputSettings } from './VoiceInputSettings'

const mockOpenMicStream = vi.fn()
vi.mock('./mic-capture', () => ({
  openMicStream: (...args: unknown[]) => mockOpenMicStream(...args),
  MicCaptureError: class MicCaptureError extends Error {
    kind: string
    constructor(kind: string, message: string) {
      super(message)
      this.kind = kind
    }
  },
  describeCaptureError: (err: unknown) => ({
    kind: 'other',
    message: err instanceof Error ? err.message : String(err),
  }),
}))

let host: HTMLDivElement | null = null
let root: Root | null = null
const statusFn = vi.fn<() => Promise<VoiceStatus>>()
const installFn = vi.fn()
const openMicSettingsFn = vi.fn(async () => ({ ok: true as const }))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('React', React)
  mockOpenMicStream.mockReset()
  statusFn.mockReset()
  installFn.mockReset()
  openMicSettingsFn.mockClear()

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: vi.fn(async () => [
        { kind: 'audioinput', deviceId: 'mic-1', label: 'MacBook Pro 麦克风' },
      ]),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  })
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      voiceInput: {
        status: statusFn,
        install: installFn,
        openMicrophoneSettings: openMicSettingsFn,
      },
    },
  })

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
    root = null
  }
  host?.remove()
  host = null
  vi.unstubAllGlobals()
})

describe('VoiceInputSettings', () => {
  it('offers direct model download and shortcut/component jump actions when not installed', async () => {
    statusFn.mockResolvedValue({
      resource: {
        componentId: 'xasr-zh-en-model',
        displayName: 'X-ASR',
        constrainedVersion: '1',
        availableVersion: '1',
        updateAvailable: false,
        health: 'not-installed',
        installedVersion: null,
        phase: 'idle',
        activation: 'domain-managed',
        progress: null,
        failure: null,
      },
      microphone: 'not-determined',
      activeSessionId: null,
    })
    installFn.mockResolvedValue({ ok: true })

    const onOpenShortcuts = vi.fn()
    const onOpenComponents = vi.fn()
    await act(async () => {
      root!.render(
        <VoiceInputSettings
          settings={{ ...DEFAULT_SETTINGS }}
          update={vi.fn()}
          onReset={vi.fn()}
          onOpenShortcuts={onOpenShortcuts}
          onOpenComponents={onOpenComponents}
        />,
      )
    })

    expect(host!.textContent).toContain('未安装')
    expect(host!.textContent).toContain('下载模型（约 130 MiB）')
    expect(host!.textContent).toContain('测试并申请授权')

    const shortcutBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '修改快捷键',
    )!
    await act(async () => {
      shortcutBtn.click()
    })
    expect(onOpenShortcuts).toHaveBeenCalledTimes(1)

    const downloadBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('下载模型'),
    )!
    await act(async () => {
      downloadBtn.click()
    })
    expect(installFn).toHaveBeenCalledTimes(1)
  })

  it('cancels pending mic stream if user clicks stop test before openMicStream resolves', async () => {
    statusFn.mockResolvedValue({
      resource: {
        componentId: 'xasr-zh-en-model',
        displayName: 'X-ASR',
        constrainedVersion: '1',
        availableVersion: '1',
        updateAvailable: false,
        health: 'healthy',
        installedVersion: '1',
        phase: 'idle',
        activation: 'domain-managed',
        progress: null,
        failure: null,
      },
      microphone: 'granted',
      activeSessionId: null,
    })

    let resolveStream!: (value: { stream: MediaStream; fellBack: boolean }) => void
    const stopTrack = vi.fn()
    mockOpenMicStream.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStream = resolve
        }),
    )

    await act(async () => {
      root!.render(
        <VoiceInputSettings
          settings={{ ...DEFAULT_SETTINGS, voiceInputSilenceTimeoutSec: 30 }}
          update={vi.fn()}
          onReset={vi.fn()}
        />,
      )
    })

    // 修改项显示单项恢复默认
    expect(host!.textContent).toContain('恢复默认')

    const startBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '开始测试',
    )!
    await act(async () => {
      startBtn.click()
    })
    const stopBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '停止测试',
    )!
    expect(stopBtn).toBeDefined()

    // 授权未完成前点停止测试
    await act(async () => {
      stopBtn.click()
    })
    // 随后流才返回：应立即关闭 track 且保持 idle
    await act(async () => {
      resolveStream({
        stream: { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream,
        fellBack: false,
      })
    })
    expect(stopTrack).toHaveBeenCalledTimes(1)
    expect(host!.textContent).toContain('开始测试')
  })

  it('refreshes microphone permission on window focus and preserves non-standard silence timeout', async () => {
    statusFn
      .mockResolvedValueOnce({
        resource: null,
        microphone: 'denied',
        activeSessionId: null,
      })
      .mockResolvedValueOnce({
        resource: null,
        microphone: 'granted',
        activeSessionId: null,
      })

    await act(async () => {
      root!.render(
        <VoiceInputSettings
          settings={{ ...DEFAULT_SETTINGS, voiceInputSilenceTimeoutSec: 90 }}
          update={vi.fn()}
        />,
      )
    })

    expect(host!.textContent).toContain('已拒绝')
    const silenceSelect = host!.querySelector<HTMLSelectElement>('#voice-input-silence')!
    expect(silenceSelect.value).toBe('90')
    expect(silenceSelect.selectedOptions[0]?.textContent).toBe('90 秒')

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(host!.textContent).toContain('已允许')
  })

  it('releases mic stream when AudioContext construction throws and times out stuck install', async () => {
    vi.useFakeTimers()
    const origAudioContext = globalThis.AudioContext
    try {
      statusFn.mockResolvedValue({
        resource: {
          componentId: 'xasr-zh-en-model',
          displayName: 'X-ASR',
          constrainedVersion: '1',
          availableVersion: '1',
          updateAvailable: false,
          health: 'not-installed',
          installedVersion: null,
          phase: 'idle',
          activation: 'domain-managed',
          progress: null,
          failure: null,
        },
        microphone: 'granted',
        activeSessionId: null,
      })
      installFn.mockResolvedValue({ ok: true })
      const stopTrack = vi.fn()
      mockOpenMicStream.mockResolvedValue({
        stream: { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream,
        fellBack: false,
      })
      vi.stubGlobal(
        'AudioContext',
        class BrokenAudioContext {
          constructor() {
            throw new Error('audio init failed')
          }
        },
      )

      await act(async () => {
        root!.render(<VoiceInputSettings settings={{ ...DEFAULT_SETTINGS }} update={vi.fn()} />)
      })

      // 1. AudioContext 异常时立即释放麦克风并展示错误
      const startBtn = Array.from(host!.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '开始测试',
      )!
      await act(async () => {
        startBtn.click()
      })
      expect(stopTrack).toHaveBeenCalledTimes(1)
      expect(host!.textContent).toContain('无法初始化音频检测')

      // 2. 点击下载但后台始终停在 idle 时，超时后退出下载态并给出提示
      const downloadBtn = Array.from(host!.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('下载模型'),
      )!
      await act(async () => {
        downloadBtn.click()
      })
      expect(host!.textContent).toContain('下载中…')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000)
      })
      expect(host!.textContent).not.toContain('下载中…')
      expect(host!.textContent).toContain('未能启动模型下载')
    } finally {
      vi.useRealTimers()
      if (origAudioContext) vi.stubGlobal('AudioContext', origAudioContext)
    }
  })
})
