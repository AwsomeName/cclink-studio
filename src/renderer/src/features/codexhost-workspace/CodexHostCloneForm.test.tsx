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
  const api = { cloneOptions: vi.fn(), cloneProject: vi.fn(), cancelClone: vi.fn() }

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
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = { codexHostWorkspace: api }
    onStartOpen = vi.fn()
    onBack = vi.fn()
    props = {
      machine: { id: MACHINE_ID, name: 'Studio Mac', originKind: 'lan' },
      cleanMachineName: 'Studio Mac',
      parent: PARENT,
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

  it('derives an editable folder and full target, then clones with the saved account', async () => {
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
      auth: 'saved',
    })
    expect(onStartOpen.mock.calls).toEqual([[PARENT + '/web', 'web']])
  })

  it.each([
    ['git@github.com:acme/web.git', '目前仅支持 GitHub HTTPS'],
    ['https://gitlab.com/acme/web.git', '目前仅支持 GitHub HTTPS'],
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

  it('sends a temporary token once and wipes the input before sending', async () => {
    await render()
    await fill('仓库地址', REPO)
    await click('克隆并打开')
    const input = field('GitHub Token')
    expect(input.type).toBe('password')
    expect(document.activeElement).toBe(input)
    expect(button('继续', dialog()!).disabled).toBe(true)
    await fill('GitHub Token', TOKEN)
    let valueWhenSent: string | undefined
    api.cloneProject.mockImplementationOnce(async () => {
      valueWhenSent = input.value
      return { success: false, error: { code: 'AUTH_FAILED', message: '无法访问仓库' } }
    })
    await click('继续', dialog()!)
    expect(valueWhenSent).toBe('')
    expect(api.cloneProject).toHaveBeenCalledWith(
      expect.objectContaining({ auth: 'temporary', token: TOKEN }),
    )
    expect(container.textContent).toContain('无法访问仓库')
    expect(container.innerHTML).not.toContain(TOKEN)
    expect(onStartOpen).not.toHaveBeenCalled()

    await click('克隆并打开')
    expect(field('GitHub Token').value).toBe('')
  })

  it.each(['取消', '关闭 Token 窗口', 'Escape', 'unmount'])(
    'wipes the token on %s without cloning',
    async (way) => {
      await render()
      await fill('仓库地址', REPO)
      await click('克隆并打开')
      const input = field('GitHub Token')
      await fill('GitHub Token', TOKEN)
      if (way === 'unmount') await act(async () => root.render(null))
      else if (way === 'Escape')
        await act(async () => {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
      else await click(way, dialog()!)
      expect(input.value).toBe('')
      expect(dialog()).toBeNull()
      expect(api.cloneProject).not.toHaveBeenCalled()
      expect(onBack).not.toHaveBeenCalled()
    },
  )

  it('skips the token for a public repository', async () => {
    await render()
    await fill('仓库地址', REPO)
    await click('克隆并打开')
    const input = field('GitHub Token')
    await fill('GitHub Token', TOKEN)
    await click('公开仓库，跳过', dialog()!)
    expect(input.value).toBe('')
    expect(api.cloneProject.mock.calls[0]?.[0]).toMatchObject({ auth: 'public' })
    expect(api.cloneProject.mock.calls[0]?.[0]).not.toHaveProperty('token')
  })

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
    expect(button('克隆并打开')).toBeUndefined()
    expect(api.cloneProject).toHaveBeenCalledTimes(1)
    expect(onStartOpen).not.toHaveBeenCalled()
    await click('返回目录检查')
    expect(onBack).toHaveBeenCalledWith(true)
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
