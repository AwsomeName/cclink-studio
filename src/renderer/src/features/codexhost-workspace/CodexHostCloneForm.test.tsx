// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexHostCloneForm, type CodexHostCloneFormProps } from './CodexHostCloneForm'

const MACHINE_ID = '11111111-1111-4111-8111-111111111111'
const PARENT = '/Users/alice/Projects'
const REPO = 'https://github.com/acme/studio-web'
const TOKEN = 'test-only-value'

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('CodexHostCloneForm', () => {
  let container: HTMLDivElement
  let root: Root
  let props: CodexHostCloneFormProps
  let onStartOpen: ReturnType<typeof vi.fn<CodexHostCloneFormProps['onStartOpen']>>
  let onBack: ReturnType<typeof vi.fn<CodexHostCloneFormProps['onBack']>>
  let requestCount: number
  const api = {
    cloneOptions: vi.fn(),
    cloneProject: vi.fn(),
    cancelClone: vi.fn(),
    prepareOpen: vi.fn(),
  }

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    requestCount = 0
    vi.stubGlobal('crypto', { randomUUID: () => 'request-' + ++requestCount })
    api.cloneOptions
      .mockReset()
      .mockResolvedValue({ success: true, value: { connected: false, enabled: true } })
    api.cloneProject
      .mockReset()
      .mockResolvedValue({ success: true, value: { path: PARENT + '/studio-web' } })
    api.cancelClone.mockReset().mockResolvedValue({ success: true, value: null })
    api.prepareOpen.mockReset()
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = { codexHostWorkspace: api }
    onStartOpen = vi.fn()
    onBack = vi.fn()
    props = {
      machine: { id: MACHINE_ID, name: 'Studio Mac', originKind: 'lan' },
      cleanMachineName: 'Studio Mac',
      parent: PARENT,
      browsable: true,
      opening: false,
      openError: null,
      onStartOpen,
      onBack,
      onRunningChange: vi.fn(),
      onOpenRemoteDevices: vi.fn(),
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  async function render(overrides: Partial<CodexHostCloneFormProps> = {}) {
    props = { ...props, ...overrides }
    await act(async () => root.render(<CodexHostCloneForm {...props} />))
  }
  function field(label: string): HTMLInputElement {
    const element = Array.from(container.querySelectorAll('label')).find(
      (item) => item.textContent === label,
    )
    return document.getElementById(element!.htmlFor) as HTMLInputElement
  }
  async function fill(label: string, value: string) {
    await act(async () => setInputValue(field(label), value))
  }
  function button(label: string, scope: ParentNode = container): HTMLButtonElement {
    return Array.from(scope.querySelectorAll('button')).find(
      (item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label,
    )!
  }
  async function click(label: string, scope?: ParentNode) {
    const element = button(label, scope)
    expect(element?.disabled, label).toBe(false)
    await act(async () => element.click())
  }
  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')
  function deferClone() {
    let resolve!: (value: unknown) => void
    api.cloneProject.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    return (value: unknown) => act(async () => resolve(value))
  }
  async function useSavedAccount() {
    api.cloneOptions.mockResolvedValue({ success: true, value: { connected: true, enabled: true } })
    await render()
    await fill('仓库地址', REPO)
  }
  const tokenRequired = (message = '远端没有权限') => ({
    success: false,
    error: { code: 'TOKEN_REQUIRED', message },
  })
  /** The first attempt without a token fails, which opens the dialog. */
  async function openTokenDialog() {
    await render()
    await fill('仓库地址', REPO)
    api.cloneProject.mockResolvedValueOnce(tokenRequired())
    await click('克隆并打开')
    expect(dialog()).not.toBeNull()
  }

  it.each([true, false])(
    'first tries the access of the remote computer (connected: %s)',
    async (connected) => {
      api.cloneOptions.mockResolvedValue({ success: true, value: { connected, enabled: true } })
      await render()
      await fill('仓库地址', REPO)
      const settle = deferClone()
      await click('克隆并打开')
      expect(dialog()).toBeNull()
      expect(api.cloneProject.mock.calls[0]?.[0]).toMatchObject({ auth: 'remote' })
      expect(api.cloneProject.mock.calls[0]?.[0]).not.toHaveProperty('token')
      await settle({ success: true, value: { path: PARENT + '/studio-web' } })
      expect(dialog()).toBeNull()
      expect(onStartOpen).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['git@github.com:acme/web.git', 'https://gitlab.com/acme/web.git'])(
    'clones %s with remote access only and never asks for a token',
    async (url) => {
      await render()
      await fill('仓库地址', url)
      expect(field('子目录名').value).toBe('web')
      for (const code of ['AUTH_FAILED', 'TOKEN_REQUIRED', 'ACCESS_UNCERTAIN']) {
        api.cloneProject.mockResolvedValueOnce({
          success: false,
          error: { code, message: '请在远端配置' },
        })
        await click('克隆并打开')
        expect(api.cloneProject.mock.lastCall?.[0]).toMatchObject({ auth: 'remote' })
        expect(container.textContent).toContain('请在远端配置')
        expect(container.textContent).not.toContain('Token')
        expect(dialog()).toBeNull()
      }
    },
  )

  it.each(['NETWORK', 'OCCUPIED', 'CANCELLED', 'AUTH_FAILED', 'UNAVAILABLE'])(
    'shows %s in the form without asking for a token or repeating',
    async (code) => {
      await render()
      await fill('仓库地址', REPO)
      api.cloneProject.mockResolvedValueOnce({ success: false, error: { code, message: '原因' } })
      await click('克隆并打开')
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('原因')
      expect(dialog()).toBeNull()
      expect(api.cloneProject).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['accepted', 'undelivered'])(
    'does not ask for a token after a cancellation (%s)',
    async (kind) => {
      await render()
      await fill('仓库地址', REPO)
      const settle = deferClone()
      if (kind === 'undelivered') api.cancelClone.mockRejectedValueOnce(new Error('offline'))
      await click('克隆并打开')
      await click('取消克隆')
      await settle(tokenRequired())
      expect(dialog()).toBeNull()
      expect(container.textContent).toContain('已取消克隆')
    },
  )

  it('does not ask for a token when the result arrives after closing', async () => {
    await render()
    await fill('仓库地址', REPO)
    const settle = deferClone()
    await click('克隆并打开')
    await act(async () => root.render(null))
    await settle(tokenRequired())
    expect(dialog()).toBeNull()
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
  })

  it('derives an editable folder and full target, then clones and opens it', async () => {
    await useSavedAccount()
    expect(api.cloneOptions).toHaveBeenCalledWith({ machineId: MACHINE_ID })
    expect(field('子目录名').value).toBe('studio-web')
    expect(container.textContent).toContain(PARENT + '/studio-web')
    await fill('子目录名', 'web')
    await fill('仓库地址', REPO + '.git')
    expect(field('子目录名').value).toBe('web')
    expect(container.textContent).toContain(PARENT + '/web')

    api.cloneProject.mockResolvedValue({ success: true, value: { path: PARENT + '/web' } })
    await click('克隆并打开')
    expect(dialog()).toBeNull()
    expect(api.cloneProject).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      requestId: 'request-1',
      parent: PARENT,
      url: REPO + '.git',
      name: 'web',
      auth: 'remote',
    })
    expect(onStartOpen.mock.calls).toEqual([[PARENT + '/web', 'web']])
  })

  it.each([
    ['file:///tmp/web.git', '暂不支持这个地址'],
    ['not a repository', '暂不支持这个地址'],
    ['https://user:secret@github.com/acme/web.git', '不能包含账号'],
    ['https://github.com/acme/web.git?token=x', '不能包含账号'],
  ])('rejects %s', async (url, message) => {
    await render()
    await fill('仓库地址', url)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(message)
    expect(button('克隆并打开').disabled).toBe(true)
  })

  it('rejects an unsafe folder name', async () => {
    await render()
    await fill('仓库地址', REPO)
    await fill('子目录名', '../web')
    expect(container.textContent).toContain('请输入有效的子目录名')
    expect(button('克隆并打开').disabled).toBe(true)
  })

  it('collects nothing until the status is known, and explains why cloning is off', async () => {
    let resolve!: (value: unknown) => void
    api.cloneOptions.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    await render()
    await fill('仓库地址', REPO)
    expect(button('克隆并打开').disabled).toBe(true)
    await act(async () => resolve({ success: false, error: { code: 'TIMEOUT', message: '超时' } }))
    expect(button('克隆并打开').disabled).toBe(true)

    api.cloneOptions.mockResolvedValueOnce({
      success: true,
      value: { connected: false, enabled: false, reason: '此连接未加密' },
    })
    await click('重新检查')
    expect(container.textContent).toContain('此连接未加密')
    expect(button('克隆并打开').disabled).toBe(true)
    expect(dialog()).toBeNull()
  })

  it('sends a temporary token once, and asks again with an empty input if it fails', async () => {
    await openTokenDialog()
    expect(dialog()!.textContent).toContain('远端没有权限')
    expect(dialog()!.textContent).not.toContain('跳过')
    const input = field('GitHub Token')
    expect(input.type).toBe('password')
    expect(document.activeElement).toBe(input)
    expect(button('继续', dialog()!).disabled).toBe(true)
    await fill('GitHub Token', TOKEN)
    let valueWhenSent: string | undefined
    api.cloneProject.mockImplementationOnce(async () => {
      valueWhenSent = input.value
      return tokenRequired('临时 Token 无法访问仓库')
    })
    await click('继续', dialog()!)
    expect(valueWhenSent).toBe('')
    expect(api.cloneProject).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: 'temporary',
        token: TOKEN,
        requestId: 'request-2',
        challengeId: 'request-1',
      }),
    )
    expect(dialog()!.textContent).toContain('临时 Token 无法访问仓库')
    expect(field('GitHub Token').value).toBe('')
    expect(document.activeElement).toBe(field('GitHub Token'))
    expect(container.innerHTML).not.toContain(TOKEN)
    expect(onStartOpen).not.toHaveBeenCalled()

    // The second token goes straight out, without another remote or saved round.
    await fill('GitHub Token', 'second-value')
    await click('继续', dialog()!)
    expect(api.cloneProject.mock.calls.map(([value]) => value.auth)).toEqual([
      'remote',
      'temporary',
      'temporary',
    ])
    expect(api.cloneProject).toHaveBeenLastCalledWith(
      expect.objectContaining({
        token: 'second-value',
        requestId: 'request-3',
        challengeId: 'request-2',
      }),
    )
    expect(dialog()).toBeNull()
    expect(onStartOpen).toHaveBeenCalledTimes(1)
    expect(api.cancelClone).not.toHaveBeenCalled()
  })

  it.each([
    ['bad token!', '格式不正确'],
    ['a'.repeat(600), '过长'],
  ])('clears a malformed token locally and lets the user correct it', async (value, reason) => {
    await openTokenDialog()
    await fill('GitHub Token', value)
    await click('继续', dialog()!)
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain(reason)
    expect(field('GitHub Token').value).toBe('')
    expect(document.activeElement).toBe(field('GitHub Token'))
    expect(container.innerHTML).not.toContain(value)
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
    expect(api.cancelClone).not.toHaveBeenCalled()

    await fill('GitHub Token', TOKEN)
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull()
    await click('继续', dialog()!)
    expect(api.cloneProject).toHaveBeenLastCalledWith(
      expect.objectContaining({ token: TOKEN, challengeId: 'request-1' }),
    )
    expect(onStartOpen).toHaveBeenCalledTimes(1)
  })

  const USE_TOKEN = '地址无误，改用临时 Token'
  async function failUncertain() {
    await render()
    await fill('仓库地址', REPO)
    api.cloneProject.mockResolvedValueOnce({
      success: false,
      error: { code: 'ACCESS_UNCERTAIN', message: '仓库不存在或没有权限' },
    })
    await click('克隆并打开')
  }

  it('offers a token after an unclear refusal only when the user asks for it', async () => {
    await failUncertain()
    expect(dialog()).toBeNull()
    expect(container.textContent).toContain('仓库不存在或没有权限')
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
    await click(USE_TOKEN)
    expect(dialog()!.textContent).toContain('仓库不存在或没有权限')
    await fill('GitHub Token', TOKEN)
    await click('继续', dialog()!)
    expect(api.cloneProject).toHaveBeenLastCalledWith(
      expect.objectContaining({
        auth: 'temporary',
        requestId: 'request-2',
        challengeId: 'request-1',
      }),
    )
    expect(api.cancelClone).not.toHaveBeenCalled()
  })

  it.each([
    ['仓库地址', REPO + '-2'],
    ['子目录名', 'other'],
  ])('revokes the token offer when %s changes', async (label, value) => {
    await failUncertain()
    await fill(label, value)
    expect(button(USE_TOKEN)).toBeUndefined()
    expect(api.cancelClone.mock.calls).toEqual([[{ requestId: 'request-1' }]])
    await click('克隆并打开')
    expect(api.cloneProject.mock.lastCall?.[0]).toMatchObject({ auth: 'remote' })
  })

  it.each(['← 返回目录', '克隆并打开', 'unmount'])(
    'revokes an unused token offer on %s',
    async (way) => {
      await failUncertain()
      if (way === 'unmount') await act(async () => root.render(null))
      else await click(way)
      expect(api.cancelClone.mock.calls).toEqual([[{ requestId: 'request-1' }]])
    },
  )

  it.each(['取消', '关闭 Token 窗口', 'Escape', 'unmount'])(
    'wipes the token on %s without cloning again',
    async (way) => {
      await openTokenDialog()
      const input = field('GitHub Token')
      await fill('GitHub Token', TOKEN)
      if (way === 'unmount') await act(async () => root.render(null))
      else if (way === 'Escape')
        await act(async () => {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
      else await click(way, dialog()!)
      expect(input.value).toBe('')
      expect(api.cancelClone.mock.calls).toEqual([[{ requestId: 'request-1' }]])
      expect(dialog()).toBeNull()
      expect(api.cloneProject).toHaveBeenCalledTimes(1)
      expect(onBack).not.toHaveBeenCalled()
      if (way !== 'unmount') expect(button('克隆并打开').disabled).toBe(false)
    },
  )

  it.each(['CLONE_UNKNOWN', 'rejected'])('never repeats an uncertain clone (%s)', async (kind) => {
    await useSavedAccount()
    if (kind === 'rejected') api.cloneProject.mockRejectedValueOnce(new Error('ipc closed'))
    else
      api.cloneProject.mockResolvedValueOnce({
        success: false,
        error: { code: kind, message: '连接中断' },
      })
    await click('克隆并打开')
    expect(container.textContent).toContain('克隆结果待确认')
    expect(dialog()).toBeNull()
    expect(button('克隆并打开')).toBeUndefined()
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
    expect(onStartOpen).not.toHaveBeenCalled()
    await click('返回目录检查')
    expect(onBack).toHaveBeenCalledWith(true)
  })

  async function loseCloneOutsideHome() {
    await render({ parent: '/srv/work', browsable: false })
    await fill('仓库地址', REPO)
    api.cloneProject.mockResolvedValueOnce({
      success: false,
      error: { code: 'CLONE_UNKNOWN', message: '连接中断' },
    })
    await click('克隆并打开')
    expect(button('返回目录检查')).toBeUndefined()
    expect(api.prepareOpen).not.toHaveBeenCalled()
  }

  it.each([
    [{ success: true, value: { ok: true, path: '/srv/work/studio-web' } }, '不代表克隆已完成'],
    [
      { success: true, value: { ok: false, code: 'WORKSPACE_NOT_FOUND', message: '' } },
      '暂未找到目标文件夹',
    ],
    [
      { success: true, value: { ok: false, code: 'ACCESS_DENIED', message: '无权访问' } },
      '无法核对：无权访问',
    ],
    [{ success: false, error: { code: 'TIMEOUT', message: '超时' } }, '无法核对：超时'],
  ])('only checks an uncertain target outside the home (%#)', async (result, message) => {
    await loseCloneOutsideHome()
    api.prepareOpen.mockResolvedValueOnce(result)
    await click('核对目标文件夹')
    expect(api.prepareOpen.mock.calls).toEqual([
      [{ machineId: MACHINE_ID, path: '/srv/work/studio-web' }],
    ])
    expect(container.textContent).toContain(message)
    expect(container.textContent).toContain('克隆结果待确认')
    expect(container.textContent).toContain('/srv/work/studio-web')
    expect(button('核对目标文件夹').disabled).toBe(false)
    expect(onStartOpen).not.toHaveBeenCalled()
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
  })

  it('ignores a target check that finishes after going back', async () => {
    await loseCloneOutsideHome()
    let resolve!: (value: unknown) => void
    api.prepareOpen.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    await click('核对目标文件夹')
    expect(button('核对目标文件夹').disabled).toBe(true)
    await click('返回')
    expect(onBack).toHaveBeenCalledWith(true)
    await act(async () => resolve({ success: true, value: { ok: true, path: '/srv/work/x' } }))
    expect(container.textContent).not.toContain('目标文件夹已存在')
    expect(onStartOpen).not.toHaveBeenCalled()
  })

  it('only retries opening after the clone succeeded', async () => {
    await useSavedAccount()
    await click('克隆并打开')
    await render({
      openError: {
        code: 'WORKSPACE_NOT_FOUND',
        title: '找不到这个文件夹',
        body: '请检查',
        detail: '',
      },
    })
    expect(container.textContent).toContain('克隆已完成，但打开失败')
    expect(button('克隆并打开')).toBeUndefined()
    await click('重试打开')
    expect(onStartOpen).toHaveBeenCalledTimes(2)
    expect(onStartOpen).toHaveBeenLastCalledWith(PARENT + '/studio-web', 'studio-web')
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
  })

  it('returns to the form once the remote confirms cancellation', async () => {
    await useSavedAccount()
    const settle = deferClone()
    await click('克隆并打开')
    expect(props.onRunningChange).toHaveBeenLastCalledWith(true)
    await click('取消克隆')
    expect(api.cancelClone.mock.calls).toEqual([[{ requestId: 'request-1' }]])
    expect(container.textContent).toContain('正在取消克隆')
    await settle({ success: false, error: { code: 'CLONE_CANCELLED', message: '已取消克隆' } })
    expect(container.textContent).toContain('已取消克隆')
    expect(field('仓库地址').value).toBe(REPO)
    expect(props.onRunningChange).toHaveBeenLastCalledWith(false)
  })

  it('does not auto-open when the clone finishes after a failed cancellation', async () => {
    await useSavedAccount()
    const settle = deferClone()
    api.cancelClone.mockRejectedValueOnce(new Error('offline'))
    await click('克隆并打开')
    await click('取消克隆')
    expect(button('重试取消').disabled).toBe(false)
    await settle({ success: true, value: { path: PARENT + '/studio-web' } })
    expect(onStartOpen).not.toHaveBeenCalled()
    await click('打开项目')
    expect(onStartOpen).toHaveBeenCalledTimes(1)
  })

  it('cancels on unmount and ignores the late result', async () => {
    await useSavedAccount()
    const settle = deferClone()
    await click('克隆并打开')
    await act(async () => root.render(null))
    expect(api.cancelClone).toHaveBeenCalledWith({ requestId: 'request-1' })
    await settle({ success: true, value: { path: PARENT + '/studio-web' } })
    expect(onStartOpen).not.toHaveBeenCalled()
  })
})
