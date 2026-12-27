// @vitest-environment jsdom
import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryReply, MemoryRequest, MemoryView } from '@shared/personal-memory'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isCommandBlockedBySettings } from '../shortcuts/use-shortcut-router'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { PersonalMemoryPanel } from './PersonalMemoryPanel'
import { refreshMemoryPendingBadge, useMemoryLink } from './MemoryProposal'

function sampleView(overrides: Partial<MemoryView> = {}): MemoryView {
  const folderId = '11111111-1111-4111-8111-111111111111'
  const noteId = '22222222-2222-4222-8222-222222222222'
  return {
    format: 1,
    revision: 3,
    folders: [{ id: folderId, name: '未分类', search: false, github: false, cloudflare: false }],
    entries: [
      {
        id: noteId,
        folder: folderId,
        title: '周报先写结论',
        text: '先给结论再列阻塞项',
        enabled: true,
        inject: false,
        workspace: null,
        agent: null,
        version: 1,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        source: '手写',
      },
    ],
    uses: [],
    github: { copies: [], pending: [], attempts: [] },
    cloudflare: { copies: [], pending: [], attempts: [] },
    branch: 'studio-memory-0123456789abcdef',
    running: [],
    workspaces: [],
    ...overrides,
  }
}

describe('PersonalMemoryPanel standalone entry', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null
  const memoryMock = vi.fn<(input: MemoryRequest) => Promise<MemoryReply>>()

  const accountStatus = vi.fn()
  const listRepos = vi.fn()
  const button = (label: string) => {
    const found = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith(label),
    )
    if (!found) throw Error('missing button ' + label)
    return found
  }
  const click = async (label: string) => act(async () => button(label).click())
  const openSync = async (view: MemoryView) => {
    memoryMock.mockResolvedValue({ view })
    useAppPageStore.getState().openMemory()
    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })
    await click('同步管理')
    return container!.querySelector('dialog')!
  }
  const typeRepository = async (name: string) =>
    act(async () => {
      const input = container!.querySelector<HTMLInputElement>('#pm-repo-name')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const legacy = () => {
    const view = sampleView({ repository: 'alice/my-space', personalRepository: 'alice/my-space' })
    view.github.destination = view.repository
    view.folders[0].github = true
    view.folders.push({
      ...view.folders[0],
      id: '33333333-3333-4333-8333-333333333333',
      name: '项目',
      github: false,
    })
    return view
  }
  beforeEach(() => {
    accountStatus.mockReset().mockResolvedValue({ tokenConfigured: true, username: 'alice' })
    listRepos.mockReset().mockResolvedValue({
      success: true,
      username: 'alice',
      repositories: [{ fullName: 'alice/my-space' }, { fullName: 'alice/private-memory' }],
    })
    vi.stubGlobal('React', React)
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open')
    }
    memoryMock.mockReset()
    memoryMock.mockResolvedValue({ view: sampleView() })
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      personalApp: { memory: memoryMock },
      gitBackup: { getAccountStatus: accountStatus, listPrivateRepositories: listRepos },
    }
    useAppPageStore.setState(useAppPageStore.getInitialState(), true)
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState(), true)
    useMemoryLink.setState({ id: undefined, pendingCount: 0 })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    vi.unstubAllGlobals()
    container?.remove()
    container = null
  })

  it('opens symmetrically without personal space, configures independent GitHub repo, and closes on Escape', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/work/air-app') })
    useAppPageStore.getState().openMemory()
    expect(useAppPageStore.getState().page).toBe('memory')

    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })

    expect(container!.textContent).toContain('个人记忆 / 全部记忆')
    expect(container!.textContent).toContain('← 返回 air-app')
    expect(container!.textContent).toContain('周报先写结论')

    // Open sync management modal and save an independent GitHub repository
    const syncBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('同步管理'),
    )!
    await act(async () => syncBtn.click())

    expect(button('预览并设置').disabled).toBe(true)
    expect(container!.querySelector<HTMLInputElement>('#pm-repo-name')?.value).toBe('my-memory')
    await click('绑定已有私有仓库')
    expect(listRepos).toHaveBeenCalledOnce()
    expect(container!.querySelector('option[value="alice/private-memory"]')).toBeTruthy()
    await typeRepository('https://github.com/alice/private-memory.git')
    await click('校验并绑定')
    expect(memoryMock).toHaveBeenCalledWith({
      op: 'githubRepo',
      revision: 3,
      previous: null,
      deleteBranch: false,
      folders: [],
      target: {
        kind: 'existing',
        account: 'alice',
        repository: 'https://github.com/alice/private-memory.git',
      },
    })

    // While dialog is open, Escape must NOT close the whole memory view
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(useAppPageStore.getState().page).toBe('memory')

    // Close dialog, then Escape returns to workbench
    const closeBtn = container!.querySelector<HTMLButtonElement>('dialog .pm-close')!
    await act(async () => closeBtn.click())
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(useAppPageStore.getState().page).toBe('workbench')

    // Pending badge helper updates immediately when a folder has unsynced items
    const pendingView = sampleView({
      folders: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: '未分类',
          search: false,
          github: true,
          cloudflare: false,
        },
      ],
    })
    memoryMock.mockResolvedValueOnce({ view: pendingView })
    await act(async () => {
      refreshMemoryPendingBadge()
      await Promise.resolve()
    })
    expect(useMemoryLink.getState().pendingCount).toBe(1)
  })

  it('guides users without a token to GitHub connection settings', async () => {
    accountStatus.mockResolvedValue({ tokenConfigured: false, username: 'alice' })
    const dialog = await openSync(sampleView({ personalRepository: 'alice/my-space' }))
    expect(dialog.textContent).toContain('先连接 GitHub 账号')
    expect(dialog.textContent).not.toContain('alice/my-space')
    expect(dialog.querySelector('#pm-repo-name')).toBeNull()
    expect(button('配置 GitHub 连接').classList.contains('primary')).toBe(true)
    await click('配置 GitHub 连接')
    expect(useAppPageStore.getState().page).toBe('settings')
    expect(useAppPageStore.getState().settingsSection).toBe('connections:github')
  })

  it('creates my-memory by default, keeps errors in the same dialog and never offers the diary', async () => {
    const dialog = await openSync(sampleView({ personalRepository: 'alice/my-space' }))
    expect(dialog.textContent).toContain('未绑定独立仓库')
    expect(dialog.textContent).toContain('alice/my-memory')
    expect(dialog.textContent).not.toContain('沿用我的空间仓库')
    expect(dialog.textContent).not.toContain('打开我的空间同步设置')
    memoryMock.mockResolvedValueOnce({ error: '同名仓库已存在' })
    await click('一键新建并绑定')
    expect(memoryMock).toHaveBeenLastCalledWith({
      op: 'githubRepo',
      revision: 3,
      previous: null,
      deleteBranch: false,
      folders: [],
      target: { kind: 'create', account: 'alice', repository: 'my-memory' },
    })
    expect(dialog.textContent).toContain('同名仓库已存在')
    await click('绑定已有私有仓库')
    expect(dialog.querySelector('option[value="alice/my-space"]')).toBeNull()
    await typeRepository('ALICE/my-space')
    await click('校验并绑定')
    expect(dialog.textContent).toContain('请选择独立于')
    expect(memoryMock).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])(
    'previews legacy migration within the dialog, preserves selections, allows adjustment and cancels without writes (explicit=%s)',
    async (explicit) => {
      const data = legacy()
      if (explicit) data.githubRepository = 'Alice/My-Space'
      else data.personalRepository = undefined
      const dialog = await openSync(data)
      expect(dialog.textContent).toContain('历史沿用「我的空间」')
      expect(button('一键剥离并新建独立仓库').classList.contains('primary')).toBe(true)
      expect(button('剥离并绑定已有仓库').classList.contains('primary')).toBe(false)
      expect(button('解绑并剥离')).toBeTruthy()
      await click('剥离并绑定已有仓库')
      expect(dialog.querySelector('#pm-repo-name')?.getAttribute('placeholder')).toContain(
        'https://github.com',
      )
      await click('← 返回')
      await click('一键剥离并新建独立仓库')
      expect(container!.querySelector('dialog')).toBe(dialog)
      expect(dialog.textContent).toContain('不改动 main')
      expect(dialog.textContent).toContain('无需先取消再重选')
      expect(dialog.querySelector<HTMLInputElement>('input[type=radio]')?.checked).toBe(true)
      const folders = dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
      expect(Array.from(folders, (x) => x.checked)).toEqual([true, false])
      await act(async () => folders[0].click())
      await click('取消')
      expect(memoryMock).toHaveBeenCalledTimes(1)
      await click('一键剥离并新建独立仓库')
      await act(async () =>
        dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click(),
      )
      await click('确认新建并剥离迁移')
      expect(memoryMock).toHaveBeenLastCalledWith({
        op: 'githubRepo',
        revision: 3,
        previous: data.repository,
        deleteBranch: true,
        folders: data.folders.map((f) => f.id),
        target: { kind: 'create', account: 'alice', repository: 'my-memory' },
      })
    },
  )

  it('switches an independent repo using the same preview, allows keeping the original branch and unbinding', async () => {
    const data = legacy()
    data.repository = data.githubRepository = data.github.destination = 'alice/notes'
    const dialog = await openSync(data)
    expect(dialog.textContent).toContain('独立记忆仓库')
    await click('更换仓库')
    expect(button('确认新建并剥离迁移')).toBeTruthy()
    const choices = dialog.querySelectorAll<HTMLInputElement>('input[type=radio]')
    await act(async () => choices[1].click())
    expect(button('确认新建并切换')).toBeTruthy()
    await act(async () => choices[0].click())
    await click('绑定已有私有仓库')
    expect(button('确认切换并剥离迁移')).toBeTruthy()
    await typeRepository('alice/private-memory')
    await act(async () => dialog.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click())
    expect(dialog.textContent).not.toContain('确认切换并剥离迁移')
    await click('确认切换仓库')
    expect(memoryMock).toHaveBeenLastCalledWith({
      op: 'githubRepo',
      revision: 3,
      previous: data.repository,
      deleteBranch: false,
      folders: [data.folders[0].id],
      target: { kind: 'existing', account: 'alice', repository: 'alice/private-memory' },
    })
    await click('解绑仓库')
    expect(dialog.textContent).toContain('本机记忆原文与 Agent 搜索范围不受影响')
    expect(dialog.querySelector<HTMLInputElement>('input[type=radio]')?.checked).toBe(true)
    await act(async () => dialog.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click())
    await click('确认解绑')
    expect(memoryMock).toHaveBeenLastCalledWith({
      op: 'githubRepo',
      revision: 3,
      previous: data.repository,
      deleteBranch: false,
      folders: [],
      target: null,
    })
  })

  it.each(['ignore', 'retry'] as const)(
    'keeps the new repo usable while old cleanup is pending and supports %s',
    async (action) => {
      const data = sampleView({
        githubRepository: 'alice/my-memory',
        repository: 'alice/my-memory',
        pendingCleanup: [{ repository: 'alice/my-space' }],
      })
      const dialog = await openSync(data)
      expect(dialog.textContent).toContain('原仓库记忆分支未清理成功')
      expect(dialog.textContent).toContain('alice/my-memory')
      expect(button('更换仓库').disabled).toBe(false)
      memoryMock.mockResolvedValueOnce({ view: { ...data, pendingCleanup: undefined } })
      await click(action === 'retry' ? '重试删除原仓分支' : '忽略，我自行在 GitHub 处理')
      expect(memoryMock).toHaveBeenLastCalledWith({
        op: 'githubCleanup',
        revision: 3,
        repository: 'alice/my-space',
        action,
      })
      expect(dialog.textContent).not.toContain('原仓库记忆分支未清理成功')
      expect(dialog.textContent).toContain('alice/my-memory')
    },
  )

  it('previews orphaned selections without automatically using the diary destination', async () => {
    const data = legacy()
    delete data.repository
    delete data.github.destination
    const dialog = await openSync(data)
    expect(dialog.textContent).toContain('原目标待核对 · 已暂停同步')
    expect(dialog.textContent).toContain('历史沿用「我的空间」')
    expect(dialog.textContent).not.toContain('立即同步')
    await click('一键剥离并新建独立仓库')
    expect(dialog.textContent).toContain('原同步目标缺失')
    expect(dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true)
    expect(memoryMock).toHaveBeenCalledTimes(1)
    await click('确认新建并切换')
    expect(memoryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        previous: 'alice/my-space',
        folders: [data.folders[0].id],
        deleteBranch: false,
      }),
    )
  })

  it('excludes a pending diary repository from suggestions and manual binding', async () => {
    const dialog = await openSync(sampleView({ pendingPersonalRepository: 'alice/private-memory' }))
    await click('绑定已有私有仓库')
    expect(dialog.querySelector('option[value="alice/private-memory"]')).toBeNull()
    await typeRepository('https://github.com/Alice/PRIVATE-memory.git')
    await click('校验并绑定')
    expect(dialog.textContent).toContain('请选择独立于')
    expect(memoryMock).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'requires an actual empty-target receipt before reporting zero verified entries (verified=%s)',
    async (verified) => {
      const data = legacy()
      data.repository = data.githubRepository = data.github.destination = 'alice/notes'
      data.entries = []
      if (verified) data.github.absentAt = Date.now()
      else data.github.error = '远端已有内容'
      data.pendingCleanup = [
        {
          repository: 'alice/b',
          waitingFor: verified ? undefined : data.repository,
          error: verified ? '缺少本机同步回执' : undefined,
        },
      ]
      const dialog = await openSync(data)
      expect(dialog.textContent?.includes('已核实 0 条')).toBe(verified)
      expect(button('重试删除原仓分支').disabled).toBe(!verified)
      if (verified) expect(dialog.textContent).toContain('缺少本机同步回执')
      else {
        expect(dialog.textContent).toContain('待核实 · 失败')
        await click('重试')
        expect(memoryMock).toHaveBeenLastCalledWith({ op: 'sync', target: 'github' })
      }
    },
  )

  it('shows a blocked cleanup and a sync retry instead of reporting a successful migration', async () => {
    const initial = legacy()
    const dialog = await openSync(initial)
    await click('一键剥离并新建独立仓库')
    const result = sampleView({
      revision: 4,
      folders: initial.folders,
      repository: 'alice/my-memory',
      githubRepository: 'alice/my-memory',
      github: {
        destination: 'alice/my-memory',
        error: '请核对网络',
        copies: [],
        attempts: [],
        pending: [],
      },
      pendingCleanup: [{ repository: 'alice/my-space', waitingFor: 'alice/my-memory' }],
    })
    memoryMock.mockResolvedValueOnce({ view: result })
    await click('确认新建并剥离迁移')
    expect(dialog.textContent).toContain('新仓库尚未核实，原仓分支已保留')
    expect(dialog.textContent).not.toContain('已清理本机记忆分支')
    expect(button('重试删除原仓分支').disabled).toBe(true)
    await click('重试')
    expect(memoryMock).toHaveBeenLastCalledWith({ op: 'sync', target: 'github' })
  })

  it('presents the actual migration stage reported by the main process when reopened', async () => {
    const data = sampleView({
      githubProgress: {
        stage: 2,
        previous: 'alice/my-space',
        target: 'alice/my-memory',
        create: true,
        deleteBranch: true,
        folders: 2,
        entries: 3,
      },
    })
    const dialog = await openSync(data)
    expect(dialog.querySelector('[aria-current=step]')?.textContent).toContain('阶段 2/3')
    expect(dialog.textContent).toContain('2 个已选文件夹（3 条）')
    expect(dialog.textContent).toContain('不删除原仓库')
  })

  it('ignores Escape during IME composition or inside the right-side agent chat shell', async () => {
    useAppPageStore.getState().openMemory()
    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })

    // IME composition Escape must not close memory view
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }),
      )
    })
    expect(useAppPageStore.getState().page).toBe('memory')

    // Escape dispatched inside right-side agent chat shell must not close memory view
    const chatShell = document.createElement('div')
    chatShell.className = 'agent-side-shell'
    const chatInput = document.createElement('textarea')
    chatShell.appendChild(chatInput)
    document.body.appendChild(chatShell)
    try {
      await act(async () => {
        chatInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(useAppPageStore.getState().page).toBe('memory')
      // Hidden workbench tab shortcuts are blocked in memory view while right-side chat shortcuts stay active
      expect(isCommandBlockedBySettings('workbench.closeTab')).toBe(true)
      expect(isCommandBlockedBySettings('workbench.toggleSidebar')).toBe(false)
      expect(isCommandBlockedBySettings('workbench.toggleAgentPanel')).toBe(false)
      expect(isCommandBlockedBySettings('agent.supplement', 'agent')).toBe(false)
    } finally {
      chatShell.remove()
    }
  })
})
