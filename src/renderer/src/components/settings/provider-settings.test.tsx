// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '@shared/model-connections'
import { ProviderSettings } from './provider-settings'

vi.mock('./web-search-settings', () => ({
  WebSearchConnectionForm: () => <div data-testid="web-search-form" />,
  useWebSearchStatus: () => ({ status: null, refresh: vi.fn(async () => undefined) }),
}))
vi.mock('./provider-launch', () => ({
  startModelConversation: vi.fn(),
}))
vi.mock('../common/use-opencode', () => ({
  useOpenCode: () => ({ status: null, run: vi.fn(async () => undefined) }),
}))
vi.mock('./settings-navigation', () => ({
  revealSettingsItem: () => undefined,
}))

const FIXTURE_STATE: ConnectionState = {
  version: 'v1',
  busy: false,
  quotas: {},
  items: [
    {
      id: 'deepseek:legacy-main',
      provider: 'deepseek',
      label: '主账户',
      rev: '1',
      models: ['deepseek-chat'],
      bindings: {
        claude: { model: 'deepseek-chat', preferred: true, effort: 'default', generation: '1' },
      },
    },
    {
      id: 'deepseek:search-key',
      provider: 'deepseek',
      label: '搜索专用',
      rev: '1',
      models: ['deepseek-chat'],
      bindings: {
        search: { model: '', preferred: false, effort: 'default', generation: '1' },
      },
    },
  ],
}

let host: HTMLDivElement | null = null
let root: Root | null = null
const connectionsFn = vi.fn()

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('React', React)
  connectionsFn.mockReset()
  connectionsFn.mockResolvedValue({ success: true, state: FIXTURE_STATE })
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      credentials: {
        connections: connectionsFn,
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

describe('ProviderSettings (provider-keys)', () => {
  it('removes duplicated cross-page nav buttons, bottom add/usage duplicates, and keeps single primary CTA', async () => {
    await act(async () => {
      root!.render(
        <ProviderSettings
          section="provider-keys"
          agent="claude"
          selected="deepseek"
          onSelect={vi.fn()}
          navigate={vi.fn()}
          onRefresh={vi.fn(async () => undefined)}
          onBusy={vi.fn()}
          onDirty={vi.fn()}
        />,
      )
    })

    const navText = host!.querySelector('.mc-nav')?.textContent ?? ''
    expect(navText).toContain('DeepSeek')
    expect(navText).not.toContain('其他服务连接')
    expect(host!.querySelectorAll('.mc-nav button')).toHaveLength(4)

    expect(host!.textContent).not.toContain('＋ 添加另一把密钥')
    expect(host!.textContent).not.toContain('查看用量 →')
    expect(host!.textContent).toContain('刷新模型')
    expect(host!.textContent).toContain('获取密钥 ↗')
    expect(host!.querySelector('.mc-key-mask')?.textContent).toBe('••••••••')

    // 常规多密钥视图下只保留页头唯一主蓝按钮（行内 关联使用/改用此密钥 不再用 mc-primary）
    const primaryButtons = Array.from(host!.querySelectorAll('button.mc-primary'))
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0].textContent?.trim()).toBe('＋ 添加密钥')
  })

  it('uses inline confirmation bars for remove and unlink instead of window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    await act(async () => {
      root!.render(
        <ProviderSettings
          section="provider-keys"
          agent="claude"
          selected="deepseek"
          onSelect={vi.fn()}
          navigate={vi.fn()}
          onRefresh={vi.fn(async () => undefined)}
          onBusy={vi.fn()}
          onDirty={vi.fn()}
        />,
      )
    })

    // 1. 点击移除：展开内联确认条，不触发 window.confirm
    const removeBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '移除',
    )!
    await act(async () => {
      removeBtn.click()
    })
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(host!.querySelector('.mc-confirm-bar')?.textContent).toContain('确认移除本机密钥')

    const confirmRemoveBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '确认移除',
    )!
    await act(async () => {
      confirmRemoveBtn.click()
    })
    expect(connectionsFn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'remove', id: 'deepseek:legacy-main', version: 'v1' }),
    )

    // 2. 点击解除：同样展开内联确认条
    const unlinkBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '解除',
    )!
    await act(async () => {
      unlinkBtn.click()
    })
    expect(confirmSpy).not.toHaveBeenCalled()
    const confirmUnlinkBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '确认解除',
    )!
    await act(async () => {
      confirmUnlinkBtn.click()
    })
    expect(connectionsFn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'unlink',
        id: 'deepseek:legacy-main',
        consumer: 'claude',
        version: 'v1',
      }),
    )
    confirmSpy.mockRestore()
  })

  it('keeps single primary button in empty state and clears transient confirm across section switches', async () => {
    await act(async () => {
      root!.render(
        <ProviderSettings
          section="provider-keys"
          agent="claude"
          selected="openai"
          onSelect={vi.fn()}
          navigate={vi.fn()}
          onRefresh={vi.fn(async () => undefined)}
          onBusy={vi.fn()}
          onDirty={vi.fn()}
        />,
      )
    })

    // OpenAI 未配置空态：仅空态卡片内一个主按钮，右上角不重复显示“＋ 添加密钥”
    const primaryInEmpty = Array.from(host!.querySelectorAll('button.mc-primary'))
    expect(primaryInEmpty).toHaveLength(1)
    expect(primaryInEmpty[0].textContent?.trim()).toBe('添加 OpenAI 密钥')

    // 切回 DeepSeek 并打开移除确认条，随后切换 section 到 search-service：瞬态确认条必须清空
    await act(async () => {
      root!.render(
        <ProviderSettings
          section="provider-keys"
          agent="claude"
          selected="deepseek"
          onSelect={vi.fn()}
          navigate={vi.fn()}
          onRefresh={vi.fn(async () => undefined)}
          onBusy={vi.fn()}
          onDirty={vi.fn()}
        />,
      )
    })
    const removeBtn = Array.from(host!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '移除',
    )!
    await act(async () => {
      removeBtn.click()
    })
    expect(host!.querySelector('.mc-confirm-bar')).not.toBeNull()

    await act(async () => {
      root!.render(
        <ProviderSettings
          section="search-service"
          agent="claude"
          selected="deepseek"
          onSelect={vi.fn()}
          navigate={vi.fn()}
          onRefresh={vi.fn(async () => undefined)}
          onBusy={vi.fn()}
          onDirty={vi.fn()}
        />,
      )
    })
    expect(host!.querySelector('.mc-confirm-bar')).toBeNull()
  })
})
