// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '@shared/model-connections'
import { ProviderSettings } from './provider-settings'

vi.mock('./web-search-settings', () => ({
  WebSearchConnectionForm: () => <div data-testid="web-search-form" />,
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

const MAIN = FIXTURE_STATE.items[0]
const goKey = (id: string, label: string, linked: boolean, preferred = true) => ({
  id,
  provider: 'opencode-go' as const,
  label,
  rev: '1',
  models: ['kimi-k3', 'glm-5'],
  bindings: linked
    ? {
        opencode: { model: 'kimi-k3', preferred, effort: 'default' as const, generation: '1' },
      }
    : {},
})

describe('ProviderSettings one-step setup', () => {
  const show = async (
    items: ConnectionState['items'],
    section: 'agent-models' | 'provider-keys' | 'search-service',
    selected: 'deepseek' | 'openai' | 'opencode-go' | 'anthropic',
  ) => {
    connectionsFn.mockResolvedValue({ success: true, state: { ...FIXTURE_STATE, items } })
    const navigate = vi.fn()
    await act(async () => {
      root!.render(
        <ProviderSettings
          section={section}
          agent="opencode"
          selected={selected}
          onSelect={vi.fn()}
          navigate={navigate}
          onRefresh={vi.fn(async () => undefined)}
          onBusy={vi.fn()}
          onDirty={vi.fn()}
        />,
      )
    })
    return navigate
  }
  const find = (text: string) =>
    Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
  const click = async (text: string) => {
    expect(find(text), text).toBeDefined()
    await act(async () => find(text)!.click())
  }
  const checkbox = (text: string) =>
    Array.from(host!.querySelectorAll('label'))
      .find((l) => l.textContent?.includes(text))!
      .querySelector<HTMLInputElement>('input[type=checkbox]')!
  const toggle = (text: string) => act(async () => checkbox(text).click())
  const typeKey = (value: string) =>
    act(async () => {
      const input = host!.querySelector<HTMLInputElement>('input[type=password]')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const sent = (action: string) =>
    connectionsFn.mock.calls.map(([input]) => input).filter((input) => input.action === action)

  it('verifies and enables the first key in place without leaving Agent settings', async () => {
    const navigate = await show([], 'agent-models', 'opencode-go')
    expect(host!.textContent).toContain('订阅个人 Key')
    expect(host!.textContent).toContain('自定义密钥名称（默认：OpenCode Go 主账户）')
    expect(find('获取密钥 ↗')).toBeDefined()
    expect(host!.querySelectorAll('button.mc-primary')).toHaveLength(1)
    expect(checkbox('新会话默认连接').checked).toBe(true)
    await typeKey('go-key')
    await click('验证并启用')
    expect(sent('add')).toEqual([
      {
        action: 'add',
        provider: 'opencode-go',
        label: 'OpenCode Go 主账户',
        key: 'go-key',
        version: 'v1',
        bindings: [{ consumer: 'opencode', preferred: true }],
      },
    ])
    expect(sent('bind')).toEqual([])
    expect(host!.querySelector('[aria-label="确认关联"]')).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps an existing default unless the user opts in, and binds DeepSeek to one Agent', async () => {
    await show([goKey('go-1', 'Go 主账户', true)], 'agent-models', 'deepseek')
    expect(checkbox('新会话默认连接').checked).toBe(false)
    expect(host!.textContent).toContain('当前默认：Go 主账户')
    expect(host!.textContent).toContain('不会自动开启联网搜索或影响内置 Claude Code')
    await typeKey('ds-key')
    await click('验证并启用')
    expect(sent('add')[0].bindings).toEqual([{ consumer: 'opencode', preferred: false }])
  })

  it('discards a typed key when the provider changes', async () => {
    await show([], 'agent-models', 'opencode-go')
    await typeKey('go-key')
    await show([], 'agent-models', 'openai')
    expect(host!.querySelector<HTMLInputElement>('input[type=password]')!.value).toBe('')
  })

  it('reuses a saved key with one click, or switches to entering a new one', async () => {
    await show([MAIN], 'agent-models', 'deepseek')
    expect(host!.textContent).toContain('当前用于：内置 Claude Code（默认）')
    expect(host!.querySelector('input[type=password]')).toBeNull()
    await click('改用新密钥')
    expect(host!.querySelector('input[type=password]')).not.toBeNull()
    await click('取消')
    await click('直接使用「主账户」')
    expect(sent('bind')).toEqual([
      expect.objectContaining({ id: MAIN.id, consumer: 'opencode', preferred: true }),
    ])
    expect(host!.querySelector('[aria-label="确认关联"]')).toBeNull()
  })

  it('lets the user pick which saved key to reuse', async () => {
    await show(FIXTURE_STATE.items, 'agent-models', 'deepseek')
    const select = host!.querySelector('select')!
    await act(async () => {
      select.value = 'deepseek:search-key'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(sent('bind')).toEqual([])
    await click('直接使用「搜索专用」')
    expect(sent('bind')[0]).toMatchObject({ id: 'deepseek:search-key', consumer: 'opencode' })
  })

  it('shows one key compactly and adds a second without replacing it by default', async () => {
    await show([goKey('go-1', 'Go 主账户', true)], 'agent-models', 'opencode-go')
    expect(host!.querySelector('.mc-compact-key')?.textContent).toContain('Go 主账户')
    // Only the model picker remains.
    expect(host!.querySelectorAll('select')).toHaveLength(1)
    await click('＋ 添加密钥')
    expect(checkbox('改用这把密钥').checked).toBe(false)
    await typeKey('go-key-2')
    await click('验证并保存')
    expect(sent('add')[0]).toMatchObject({ label: 'OpenCode Go 2', bindings: [] })
    await click('＋ 添加密钥')
    await toggle('改用这把密钥')
    await typeKey('go-key-2')
    await click('验证并启用')
    expect(sent('add')[1].bindings).toEqual([{ consumer: 'opencode', preferred: true }])
  })

  it('switches between several keys from a dropdown and keeps the default preference', async () => {
    await show(
      [goKey('go-1', 'Go 主账户', true, false), goKey('go-2', 'Go 备用', false)],
      'agent-models',
      'opencode-go',
    )
    expect(host!.querySelector('.mc-compact-key')).toBeNull()
    const select = host!.querySelector('select')!
    await act(async () => {
      select.value = 'go-2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(sent('bind')).toEqual([
      expect.objectContaining({ id: 'go-2', consumer: 'opencode', preferred: false }),
    ])
  })

  it('auto-enables single-purpose providers from the keys page', async () => {
    await show([], 'provider-keys', 'openai')
    await click('添加 OpenAI 密钥')
    expect(host!.textContent).toContain('保存即自动启用 本机 OpenCode')
    expect(checkbox('新会话默认连接').checked).toBe(true)
    await typeKey('openai-key')
    await click('验证并启用')
    expect(sent('add')[0].bindings).toEqual([{ consumer: 'opencode', preferred: true }])
  })

  it('stores a spare single-purpose key unless the user asks to switch', async () => {
    await show([goKey('go-1', 'Go 主账户', true)], 'provider-keys', 'opencode-go')
    await click('＋ 添加密钥')
    expect(checkbox('改用这把密钥').checked).toBe(false)
    expect(find('验证并保存')).toBeDefined()
    await toggle('改用这把密钥')
    expect(find('验证并启用')).toBeDefined()
  })

  it('offers DeepSeek consumers on one screen with search off by default', async () => {
    await show([], 'provider-keys', 'deepseek')
    await click('添加 DeepSeek 密钥')
    expect(checkbox('用于内置 Claude Code').checked).toBe(true)
    expect(checkbox('用于本机 OpenCode').checked).toBe(true)
    expect(checkbox('仍需在联网搜索页启用').checked).toBe(false)
    await typeKey('ds-key')
    await click('验证并启用')
    expect(sent('add')[0].bindings).toEqual([
      { consumer: 'claude', preferred: true },
      { consumer: 'opencode', preferred: true },
    ])
    await click('添加 DeepSeek 密钥')
    await toggle('用于内置 Claude Code')
    await toggle('用于本机 OpenCode')
    expect(find('验证并保存')).toBeDefined()
  })

  it('does not preselect DeepSeek consumers that already use another key', async () => {
    await show([MAIN], 'provider-keys', 'deepseek')
    await click('＋ 添加密钥')
    expect(checkbox('用于内置 Claude Code').checked).toBe(false)
    expect(host!.textContent).toContain('当前使用「主账户」')
    expect(checkbox('用于本机 OpenCode').checked).toBe(true)
  })

  it('enables an unused function from the key details in one click', async () => {
    await show([MAIN, goKey('go-1', 'Go 主账户', true)], 'provider-keys', 'deepseek')
    await click('一键启用')
    expect(sent('bind')).toEqual([
      expect.objectContaining({ id: MAIN.id, consumer: 'opencode', preferred: false }),
    ])
  })
})
