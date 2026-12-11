// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexHostConnectionInput,
  CodexHostInputPreview,
  CodexHostSaveOutcome,
  ComputeSlotBoard,
} from '@shared/compute-slots'
import type { CodexHostPreviewConnectionInput } from '@shared/ipc/compute-slots'
import { CodexHostConnectionDialog, type CodexHostDialogMode } from './CodexHostConnectionDialog'

const TOKEN = 'Ab3_' + 'x'.repeat(32) + 'a1b2'
const LAN_LINK = `http://192.168.1.20:4400/#token=${TOKEN}`
const HTTPS_LINK = `https://study.r.chost.dev/#token=${TOKEN}`
const EMPTY_BOARD: ComputeSlotBoard = { nodes: [], sources: [], refreshedAt: null }

function simulatePreview(
  input: CodexHostConnectionInput,
  existing: { origin: string; nodeId: string; name: string } | null,
): CodexHostInputPreview {
  const text = input.kind === 'paste' ? input.text : input.origin
  const json = text.startsWith('{') ? (JSON.parse(text) as { url: string; token: string }) : null
  const url = URL.canParse(json?.url ?? text) ? new URL(json?.url ?? text) : null
  const token =
    input.kind === 'manual'
      ? input.token
      : (json?.token ?? new URLSearchParams(url?.hash.slice(1)).get('token') ?? '')
  if (!url || url.hostname === '127.0.0.1' || token.length < 16) {
    const issue = !text
      ? input.kind === 'manual'
        ? 'invalid-address'
        : 'empty'
      : !url
        ? text === TOKEN
          ? 'bare-token'
          : 'not-a-link'
        : url.hostname === '127.0.0.1'
          ? 'local-link'
          : 'missing-token'
    return {
      ok: false,
      issue,
      detectedLabel: issue,
      maskedEcho: text.replace(TOKEN, '••••a1b2'),
      message: issue === 'missing-token' ? '缺少访问令牌' : issue,
      host: url?.host ?? null,
      prefillOrigin: issue === 'missing-token' ? (url?.origin ?? null) : null,
    }
  }
  return {
    ok: true,
    sourceFormat: json ? 'pair-json' : input.kind === 'manual' ? 'manual' : 'hash-link',
    fromPairJson: Boolean(json),
    host: url.host,
    originKind: url.protocol === 'https:' ? 'https' : 'lan',
    maskedToken: '••••' + token.slice(-4),
    tokenLength: token.length,
    existing: existing?.origin === url.origin ? existing : null,
  }
}

describe('CodexHostConnectionDialog', () => {
  let host: HTMLDivElement
  let root: Root
  let clipboardText = ''
  let existingOrigin: { origin: string; nodeId: string; name: string } | null = null
  const drafts = new Map<string, CodexHostConnectionInput>()
  const manualTokens = new Map<string, string>()

  const previewCodexHostInput = vi.fn(
    async ({ connection }: { connection: CodexHostPreviewConnectionInput }) => {
      let parsedInput: CodexHostConnectionInput

      if ('text' in connection) {
        let text = connection.text
        if (connection.edit) {
          const prev = drafts.get(connection.edit.previousId)!
          const raw = prev.kind === 'paste' ? prev.text : prev.token
          text = raw.slice(0, connection.edit.start) + text + raw.slice(connection.edit.end)
        }
        parsedInput =
          connection.origin === undefined
            ? { kind: 'paste', text }
            : { kind: 'manual', origin: connection.origin, token: text }
        if (parsedInput.kind === 'manual') manualTokens.set(connection.draftId, text)
      } else if ('token' in connection) {
        parsedInput = { kind: 'manual', origin: connection.origin, token: connection.token }
      } else if ('tokenDraftId' in connection) {
        parsedInput = {
          kind: 'manual',
          origin: connection.origin,
          token: manualTokens.get(connection.tokenDraftId) ?? '',
        }
      } else {
        if (connection.origin !== undefined) {
          if (!clipboardText.trim()) {
            return {
              success: true as const,
              value: {
                ok: false as const,
                issue: 'empty' as const,
                message: '剪贴板为空，请先复制远程访问令牌',
                host: null,
                prefillOrigin: null,
              },
            }
          }
          manualTokens.set(connection.draftId, clipboardText)
          parsedInput = { kind: 'manual', origin: connection.origin, token: clipboardText }
        } else {
          parsedInput = { kind: 'paste', text: clipboardText }
        }
      }

      drafts.set(connection.draftId, parsedInput)
      const preview = simulatePreview(parsedInput, existingOrigin)
      if (!preview.ok && preview.issue === 'bare-token' && parsedInput.kind === 'paste')
        manualTokens.set(connection.draftId, parsedInput.text)
      return { success: true as const, value: preview }
    },
  )

  const addCodexHost = vi.fn(
    async (_input: { connection: { draftId: string }; name?: string }) => ({
      success: true as const,
      value: { status: 'saved', nodeId: 'codexhost:1', board: EMPTY_BOARD } as CodexHostSaveOutcome,
    }),
  )

  const updateCodexHostConnection = vi.fn(
    async (_input: { nodeId: string; connection: { draftId: string } }) => ({
      success: true as const,
      value: { status: 'saved', nodeId: 'codexhost:1', board: EMPTY_BOARD } as CodexHostSaveOutcome,
    }),
  )

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    clipboardText = ''
    existingOrigin = null
    drafts.clear()
    manualTokens.clear()
    previewCodexHostInput.mockClear()
    addCodexHost.mockClear()
    updateCodexHostConnection.mockClear()
    localStorage.clear()
    sessionStorage.clear()
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      computeSlots: {
        clearCodexHostDraft: vi.fn(),
        verifyCodexHostInput: async () => ({
          success: true,
          value: {
            ok: true,
            matchedNodeId: existingOrigin?.nodeId ?? null,
            manifest: { hostname: 'Study', version: '1', platform: 'darwin', nodeId: 'test' },
          },
        }),
        previewCodexHostInput,
        addCodexHost,
        updateCodexHostConnection,
      },
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    vi.useRealTimers()
  })

  async function mount(
    mode: CodexHostDialogMode = { kind: 'add' },
    overrides: Partial<React.ComponentProps<typeof CodexHostConnectionDialog>> = {},
  ) {
    const onUseLocalImport = vi.fn()
    const onSaved = vi.fn()
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <CodexHostConnectionDialog
          mode={mode}
          localCandidate={{
            origin: 'http://127.0.0.1:4400',
            version: '0.37.1',
            existingNodeId: null,
          }}
          onUseLocalImport={onUseLocalImport}
          onSaved={onSaved}
          onClose={onClose}
          {...overrides}
        />,
      )
    })
    return { onUseLocalImport, onSaved, onClose }
  }

  function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function buttonByText(label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === label,
    )
    if (!found) throw new Error(`Button not found: ${label}`)
    return found
  }

  it('默认展示可见的登录链接多行输入框、次要粘贴按钮、示例 placeholder 与引导', async () => {
    await mount()
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')
    expect(textarea).not.toBeNull()
    expect(textarea?.placeholder).toContain('http://192.168.1.20:4400/#token=')
    expect(textarea?.placeholder).toContain('web pair --json')
    expect(host.querySelector('label[for="cs-codexhost-link"]')?.textContent).toBe('登录链接')
    expect(buttonByText('从剪贴板粘贴')).not.toBeNull()
    expect(host.textContent).toContain('另一台电脑 · 被控端')
    expect(buttonByText('测试连接').disabled).toBe(true)
  })

  it('在输入框粘贴登录链接或 pair JSON 后立即折叠为打码预览卡，明文令牌不留在 DOM 或 localStorage', async () => {
    const { onSaved } = await mount()
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')!
    await act(async () => {
      clipboardText = LAN_LINK
      const event = new Event('paste', { bubbles: true, cancelable: true })
      textarea.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    })

    expect(host.querySelector('textarea.cs-paste')).toBeNull()
    expect(host.querySelector('.cs-preview')?.textContent).toContain('192.168.1.20:4400')
    expect(host.querySelector('.cs-preview')?.textContent).toContain('局域网 · HTTP 明文')
    expect(host.querySelector('.cs-preview')?.textContent).toContain('••••a1b2')
    expect(host.textContent).toContain('局域网明文传输（HTTP）')
    expect(host.innerHTML).not.toContain(TOKEN)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    // 清除并重新粘贴可恢复为空输入框
    await act(async () => {
      buttonByText('清除并重新粘贴').click()
    })
    const restored = host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')
    expect(restored).not.toBeNull()
    expect(restored?.value).toBe('')
    expect(buttonByText('测试连接').disabled).toBe(true)

    // 粘贴 web pair --json 整行并填写选填名称后提交
    const pairJson = JSON.stringify({ url: 'https://study.r.chost.dev/', token: TOKEN })
    await act(async () => {
      setInputValue(restored!, pairJson)
    })
    expect(host.querySelector('.cs-preview')?.textContent).toContain('来自 web pair --json')
    expect(host.innerHTML).not.toContain(TOKEN)

    await act(async () => buttonByText('测试连接').click())
    expect(addCodexHost).not.toHaveBeenCalled()
    expect(host.textContent).toContain('✓ 令牌有效')
    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="例如：书房 Mac"]')!
    await act(async () => {
      expect(nameInput.value).toBe('Study')
      setInputValue(nameInput, '书房主机')
    })
    await act(async () => {
      buttonByText('添加主机').click()
    })
    expect(addCodexHost).toHaveBeenCalledTimes(1)
    const submitted = addCodexHost.mock.calls[0]?.[0]
    expect(submitted?.name).toBe('书房主机')
    expect(drafts.get(submitted!.connection.draftId)).toEqual({ kind: 'paste', text: pairJson })
    expect(onSaved).toHaveBeenCalledWith(EMPTY_BOARD, 'codexhost:1')
  })

  it('逐字手打保留主进程草稿，暂停后仍可继续，确认识别后显示尾号', async () => {
    await mount()
    const textarea = host.querySelector('textarea')!
    for (const ch of HTTPS_LINK) {
      await act(async () => setInputValue(textarea, textarea.value + ch))
    }
    expect(textarea.value).not.toContain(TOKEN)
    await act(async () => buttonByText('识别输入').click())
    expect(host.querySelector('.cs-preview')?.textContent).toContain('••••a1b2')
  })

  it('点击“从剪贴板粘贴”在非敏感错误时回填输入框，在含令牌拒绝或成功时不暴露明文', async () => {
    const { onUseLocalImport } = await mount()

    // 空剪贴板提示
    clipboardText = ''
    await act(async () => {
      buttonByText('从剪贴板粘贴').click()
    })
    expect(host.textContent).toContain('剪贴板为空')

    // 只有地址缺少令牌：回填到输入框供用户查看，并支持带地址转手动填写
    clipboardText = 'http://192.168.1.20:4400/'
    await act(async () => {
      buttonByText('从剪贴板粘贴').click()
    })
    expect(host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')?.value).toBe(
      'http://192.168.1.20:4400/',
    )
    expect(host.textContent).toContain('缺少访问令牌')

    // 含本机令牌的链接被拒：清空输入框且不留明文，支持跳往本机一键接入
    clipboardText = `http://127.0.0.1:4400/?token=${TOKEN}`
    await act(async () => {
      buttonByText('从剪贴板粘贴').click()
    })
    expect(host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')?.value).toContain(
      '••••a1b2',
    )
    expect(host.innerHTML).not.toContain(TOKEN)
    await act(async () => {
      buttonByText('添加这台电脑：改用本机一键接入').click()
    })
    expect(onUseLocalImport).toHaveBeenCalledTimes(1)
  })

  it('手动模式提供地址输入框与 password 令牌输入框，同时兼容剪贴板粘贴令牌', async () => {
    await mount()

    // 从缺令牌提示带地址跳到手动模式
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')!
    await act(async () => {
      setInputValue(textarea, 'http://192.168.1.20:4400/')
    })
    await act(async () => {
      buttonByText('带此地址转去手动填写').click()
    })

    const originInput = host.querySelector<HTMLInputElement>(
      'input[placeholder*="http://192.168.1.20:4400"]',
    )!
    const tokenInput = host.querySelector<HTMLInputElement>('input#cs-codexhost-token')!
    expect(originInput.value).toBe('http://192.168.1.20:4400')
    expect(tokenInput.type).toBe('password')

    // 直接在 password 框输入令牌
    await act(async () => {
      setInputValue(tokenInput, TOKEN)
    })
    expect(host.textContent).toContain('已识别 192.168.1.20:4400')
    expect(host.textContent).toContain('••••a1b2')
    expect(buttonByText('测试连接').disabled).toBe(false)

    // 先清空地址、点次要“从剪贴板粘贴”读取令牌，再补填地址也能识别
    await act(async () => {
      setInputValue(originInput, '')
      setInputValue(tokenInput, '')
    })
    clipboardText = TOKEN
    await act(async () => {
      buttonByText('从剪贴板粘贴').click()
    })
    expect(tokenInput.placeholder).toContain('已从剪贴板读取令牌')
    await act(async () => {
      setInputValue(originInput, 'https://study.r.chost.dev')
    })
    expect(host.textContent).toContain('已识别 study.r.chost.dev')
    expect(buttonByText('测试连接').disabled).toBe(false)
  })

  it('拖入裸令牌可带入手动填写，全程无需再读剪贴板', async () => {
    await mount()
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { getData: () => TOKEN } })
    await act(async () => {
      host.querySelector('textarea')!.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(host.querySelector('textarea')!.value).toBe('••••a1b2')
    await act(async () => buttonByText('带此令牌转去手动填写').click())
    await act(async () =>
      setInputValue(host.querySelector('input[placeholder^="http"]')!, 'https://study.r.chost.dev'),
    )
    expect(host.textContent).toContain('••••a1b2')
    expect(host.innerHTML).not.toContain(TOKEN)
  })

  it('保持已有地址重复提示与更新连接模式（updating）行为不变', async () => {
    existingOrigin = {
      origin: 'https://study.r.chost.dev',
      nodeId: 'codexhost:existing',
      name: '书房 Mac',
    }
    await mount()
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')!
    await act(async () => {
      setInputValue(textarea, HTTPS_LINK)
    })
    await act(async () => buttonByText('测试连接').click())
    expect(host.textContent).toContain('这个地址已经在看板上：“书房 Mac”')
    await act(async () => {
      buttonByText('用此链接更新“书房 Mac”').click()
    })
    expect(updateCodexHostConnection).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'codexhost:existing' }),
    )

    // 更新模式：无来源 Tab、无名称框、引导默认折叠、提交按钮文案为“验证并更新”
    updateCodexHostConnection.mockResolvedValueOnce({
      success: true,
      value: {
        status: 'other-machine',
        expectedName: '书房 Mac',
        incomingHostname: 'Office-Linux',
      },
    })
    await mount({
      kind: 'update',
      nodeId: 'codexhost:existing',
      name: '书房 Mac',
      host: 'study.r.chost.dev',
    })
    expect(host.querySelector('[role="tablist"]')).toBeNull()
    expect(host.querySelector('input[placeholder="例如：书房 Mac"]')).toBeNull()
    expect(host.querySelector('.cs-guide ol')).toBeNull()

    const updateTextarea = host.querySelector<HTMLTextAreaElement>('textarea.cs-paste')!
    await act(async () => {
      setInputValue(updateTextarea, HTTPS_LINK)
    })
    await act(async () => buttonByText('测试连接').click())
    await act(async () => {
      buttonByText('验证并更新').click()
    })
    expect(host.textContent).toContain('这个链接属于另一台电脑')
    expect(host.textContent).toContain('Office-Linux')
  })
})
