// @vitest-environment jsdom
import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as memoryShared from '@shared/personal-memory'
import type { CloudResult } from '@shared/ipc/cloud-services'
import { FolderMatrix } from './FolderMatrix'
import type { MemoryReply, MemoryRequest, MemoryView } from '@shared/personal-memory'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isCommandBlockedBySettings } from '../shortcuts/use-shortcut-router'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useAgentStore } from '../../stores/agent-store'
import { useSettingsStore } from '../../stores/settings-store'
import { MemoryAgentBanner, PersonalMemoryPanel } from './PersonalMemoryPanel'
import { MemoryProposal, scope, refreshMemoryPendingBadge, useMemoryLink } from './MemoryProposal'

function sampleView(overrides: Partial<MemoryView> = {}): MemoryView {
  const folderId = '11111111-1111-4111-8111-111111111111'
  const noteId = '22222222-2222-4222-8222-222222222222'
  return {
    format: 1,
    knowledge: {
      ready: false,
      pendingIds: [],
      indexed: 0,
      processing: 0,
      failed: 0,
      removing: 0,
      account: undefined,
      instance: undefined,
      error: undefined,
      usage: undefined,
      blockedMonth: undefined,
      permissionDenied: undefined,
      writeBlockedMonth: undefined,
    },
    revision: 3,
    folders: [
      {
        id: folderId,
        name: '未分类',
        search: false,
        github: false,
        cloudflare: false,
        knowledge: false,
      },
    ],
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
  const previewId = '77777777-7777-4777-8777-777777777777'
  const verify =
    vi.fn<(input: Extract<MemoryRequest, { op: 'githubPreview' }>) => Promise<MemoryReply>>()
  const button = (label: string) => {
    const found = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith(label),
    )
    if (!found) throw Error('missing button ' + label)
    return found
  }
  const click = async (label: string) => act(async () => button(label).click())
  const openSync = async (view: MemoryView) => {
    memoryMock.mockImplementation(async (input) =>
      input.op === 'githubInspect' ? { defaultBranch: false } : { view },
    )
    useAppPageStore.getState().openMemory()
    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })
    await click('云同步与知识库')
    expect(container!.querySelector('dialog')).toBeNull()
    expect(container!.querySelector('.pm-cap')?.getAttribute('aria-label')).toContain(
      'Agent 知识库',
    )
    await click('2. GitHub')
    return container!.querySelector('.pm-cap')!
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
    view.github.identity = { account: 'alice', accountId: 1, repositoryId: 10 }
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
      accountId: 1,
      generation: '1/1',
      repositories: [
        { fullName: 'alice/my-space', repositoryId: 10 },
        { fullName: 'alice/private-memory', repositoryId: 11 },
      ],
    })
    vi.stubGlobal('React', React)
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open')
    }
    verify.mockReset().mockImplementation(async (input) => ({
      githubPreview: {
        accountId: 1,
        generation: '1/1',
        id: previewId,
        repositoryId: input.repository ? (input.repositoryId ?? 23) : undefined,
      },
    }))
    memoryMock.mockReset()
    memoryMock.mockResolvedValue({ view: sampleView() })
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      personalApp: {
        memory: (input: MemoryRequest) =>
          input.op === 'githubPreview' ? verify(input) : memoryMock(input),
      },
      cloudServices: { settings: async () => ({ ok: true, value: { accounts: [] } }) },
      gitBackup: { getAccountStatus: accountStatus, listPrivateRepositories: listRepos },
    }
    useAppPageStore.setState(useAppPageStore.getInitialState(), true)
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState(), true)
    useMemoryLink.setState(useMemoryLink.getInitialState(), true)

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
    vi.useRealTimers()
    vi.unstubAllGlobals()
    container?.remove()
    container = null
  })

  it.each([
    [true, false],
    [false, true],
    [true, true],
    [false, false],
  ])('describes knowledge=%s and reading=%s independently', async (knowledge, cloudflare) => {
    const data = sampleView()
    Object.assign(data.folders[0], { search: true, knowledge, cloudflare })
    const description = scope(data.folders[0])
    expect(description.includes('仅本机')).toBe(!knowledge && !cloudflare)
    expect(description.includes('知识库')).toBe(knowledge)
    expect(description.includes('手机阅读页')).toBe(cloudflare)
    data.knowledge.removing = 1
    const dialog = await openSync(data)
    await click('1. Agent')
    expect(dialog.textContent).toContain('待撤回 1')
    expect(dialog.textContent).not.toContain('已删除')
  })
  it.each([true, false])(
    'preserves drafts and only retries independent changes (same note: %s)',
    async (same) => {
      const initial = sampleView()
      const latest = sampleView({ revision: 4 })
      if (same) {
        latest.entries[0].version++
        latest.entries[0].text = 'Agent 的新版本'
      } else
        latest.entries.push({ ...latest.entries[0], id: crypto.randomUUID(), text: '无关修改' })
      let conflict = false
      const attempts: number[] = []
      memoryMock.mockImplementation(async (input) => {
        if (input.op === 'save') {
          attempts.push(input.revision)
          expect(input.draft.text).toBe('我的草稿')
          if (!conflict) {
            conflict = true
            return { error: '记忆已变化，请重新核对后保存' }
          }
        }
        return { view: conflict ? latest : initial }
      })
      useAppPageStore.getState().openMemory()
      await act(async () =>
        root!.render(
          createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }),
        ),
      )
      await click('编辑、移动或删除')
      const input = container!.querySelector<HTMLTextAreaElement>('dialog textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          input,
          '我的草稿',
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('确认保存')
      expect(attempts).toEqual(same ? [3] : [3, 4])
      if (same) {
        expect(container!.querySelector('dialog')?.textContent).toContain('Agent 的新版本')
        expect(input.value).toBe('我的草稿')
        await click('基于最新版本保存草稿')
        expect(attempts).toEqual([3, 4])
        expect(container!.querySelector('dialog')).toBeNull()
      } else expect(container!.querySelector('dialog')).toBeNull()
    },
  )
  it.each(['auto', 'strict', 'full'] as const)(
    'shows the active %s grant and module disablement',
    async (mode) => {
      const settings = useSettingsStore.getState().settings
      const agent = useAgentStore.getState()
      try {
        useSettingsStore.setState({
          settings: { ...settings, permissionMode: 'full', disabledAgentToolModules: [] },
        })
        useAgentStore.setState({
          activeConversationId: 'chat',
          conversations: {
            chat: {
              runtime: { workspaceRef: localWorkspaceRef('/work') },
              activeRunId: 'r',
              runPermission: { runId: 'r', mode },
            } as never,
          },
        })
        await act(async () => root!.render(<MemoryAgentBanner />))
        expect(container!.textContent).toContain(
          mode === 'full' ? '完全访问 · 可管理' : mode === 'auto' ? '自动档' : '严格档',
        )
        if (mode !== 'full') expect(container!.textContent).toContain('下一轮')
        await act(async () =>
          useSettingsStore.setState({
            settings: { ...settings, disabledAgentToolModules: ['personal-memory'] },
          }),
        )
        expect(container!.textContent).toContain('已禁用')
      } finally {
        await act(async () => {
          useSettingsStore.setState({ settings })
          useAgentStore.setState(agent, true)
        })
      }
    },
  )
  it('counts a pending knowledge entry once and shows it under 待处理', async () => {
    const view = sampleView()
    view.knowledge.pendingIds = [view.entries[0].id, crypto.randomUUID()]
    view.knowledge.removing = 1
    view.github.pending = [view.entries[0].id]
    view.knowledge.processing = 1
    memoryMock.mockResolvedValue({ view })
    useAppPageStore.getState().openMemory()
    await act(async () => root!.render(<PersonalMemoryPanel sidebarVisible sidebarWidth={240} />))
    await click('待处理')
    expect(container!.querySelector('.pm-item')?.textContent).toContain('周报')
    expect(useMemoryLink.getState().pendingCount).toBe(2)
    expect(container!.textContent).toContain('1 条已删除记忆待撤回')
  })
  it('keeps folder inputs on conflict and rechecks changed scope', async () => {
    const initial = sampleView(),
      latest = sampleView({ revision: 4 })
    latest.folders[0].github = true
    const attempts: MemoryRequest[] = []
    memoryMock.mockImplementation(async (input) => {
      if (input.op === 'folder') {
        attempts.push(input)
        if (input.revision === 3) return { error: '记忆已变化' }
      }
      return { view: attempts.length ? latest : initial }
    })
    useAppPageStore.getState().openMemory()
    await act(async () => root!.render(<PersonalMemoryPanel sidebarVisible sidebarWidth={240} />))
    await click('文件夹设置')
    await act(async () =>
      container!.querySelector<HTMLInputElement>('dialog input[type=checkbox]')!.click(),
    )
    await click('确认保存范围')
    expect(container!.textContent).toContain('已保留输入')
    await click('确认保存范围')
    expect(attempts[1]).toMatchObject({ revision: 4, folder: { search: true, github: true } })
  })
  it('retains a proposal draft and ticket when the target changes', async () => {
    const state = useAgentStore.getState()
    const workspaceRef = localWorkspaceRef('/work')
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceRef })
    useAgentStore.setState({
      conversations: { chat: { runtime: { workspaceRef }, lastRunId: 'r' } as never },
    })
    const attempts: MemoryRequest[] = []
    const view = sampleView()
    memoryMock.mockImplementation(async (input) => {
      if (input.op === 'review')
        return {
          review: {
            workspace: 'A',
            revision: attempts.length ? 4 : 3,
            folders: [{ ...view.folders[0], search: !!attempts.length }],
            uses: [],
            proposal: { ticket: 'ticket', source: 'Agent', text: '原文' },
          },
        }
      if (input.op === 'decide') {
        attempts.push(input)
        if (input.revision === 3) return { error: '记忆已变化' }
        return { empty: true }
      }
      return { view }
    })
    try {
      await act(async () => root!.render(<MemoryProposal conversation="chat" />))
      expect(container!.textContent).toContain('允许 Agent 搜索')
      const input = container!.querySelector('textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          input,
          '修改的提议',
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('确认保存')
      expect(container!.textContent).toContain('已保留输入')
      await click('确认保存')
      expect(attempts[1]).toMatchObject({
        ticket: 'ticket',
        revision: 4,
        draft: { text: '修改的提议', workspace: 'A' },
      })
    } finally {
      await act(async () => useAgentStore.setState(state, true))
    }
  })
  it('opens each Cloudflare account independently', async () => {
    const data = sampleView()
    data.knowledge.account = 'b'.repeat(32)
    data.deploy = {
      name: 'studio-memory-' + 'd'.repeat(24),
      account: 'a'.repeat(32),
      step: 5,
      email: 'a@example.org',
      domain: 'example',
      existing: false,
    }
    await openSync(data)
    await click('1. Agent')
    const controls = Array.from(
      container!.querySelectorAll<HTMLButtonElement>('.pm-connections button'),
    ).filter((b) => b.textContent === '补充 Token')
    expect(controls).toHaveLength(2)
    for (const [index, id] of [data.knowledge.account, data.deploy.account].entries()) {
      await act(async () => controls[index].click())
      expect(
        container!.querySelector<HTMLInputElement>('dialog input[placeholder*="Account ID"]')
          ?.value,
      ).toBe(id)
      await click('关闭')
    }
  })
  it('offers an explicit replacement for a removed binding and does not silently switch it', async () => {
    const data = indexedView()
    data.folders[0].knowledge = false
    data.knowledge.indexed = 0
    data.knowledgeItems = []
    data.knowledgeReceipts = []
    const account = 'a'.repeat(32)
    window.cclinkStudio.cloudServices.settings = async () => ({
      ok: true,
      value: {
        items: [],
        accounts: [
          {
            account,
            alias: 'new',
            configured: true,
            verified: new Date(1).toISOString(),
            access: ['Worker'],
            projects: 0,
          },
        ],
      },
    })
    await openSync(data)
    await click('1. Agent')
    const select = container!.querySelector<HTMLSelectElement>('[aria-label="知识库账号"]')!
    expect(select.value).toBe(data.knowledge.account)
    expect(button('重试知识库').disabled).toBe(true)
    await act(async () => {
      select.value = account
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(memoryMock.mock.calls.some(([i]) => i.op === 'knowledge')).toBe(false)
    await click('切换并启用知识库')
    expect(memoryMock).toHaveBeenCalledWith({ op: 'knowledge', account, revision: 3 })
  })
  it('confirms only enabled uploads, retains a separate reader scope and drops drafts on hide', async () => {
    const data = indexedView()
    data.folders[0].knowledge = false
    data.entries.push({
      ...data.entries[0],
      id: crypto.randomUUID(),
      enabled: false,
      title: '不应索引',
    })
    data.deploy = {
      account: 'b'.repeat(32),
      step: 5,
      name: 'studio-memory-' + 'a'.repeat(24),
      domain: 'example',
      email: 'a@example.org',
      existing: false,
    }
    await openSync(data)
    await click('1. Agent')
    await toggleSwitch('加入知识库')
    expect(container!.querySelector('.pm-matrix')?.textContent).toContain('2 条（启用 1）')
    expect(container!.querySelector('.pm-matrix-status')?.textContent).toBe('待确认')
    expect(container!.querySelector('.pm-confirm')?.textContent).toContain('上传 1 条启用正文')
    expect(container!.querySelector('.pm-confirm')?.textContent).not.toContain('不应索引')
    await click('3. 手机')
    await toggleSwitch('同步到阅读页')
    expect(container!.querySelector('.pm-confirm')?.textContent).toContain('同步 2 条')
    expect(container!.querySelector('.pm-confirm')?.textContent).toContain('example.workers.dev')
    await act(async () => {
      root!.render(<PersonalMemoryPanel suspended sidebarVisible sidebarWidth={240} />)
      useAppPageStore.setState({ page: 'settings' })
    })
    await act(async () => useAppPageStore.setState({ page: 'memory' }))
    expect(container!.querySelector('.pm-confirm')).toBeNull()
    expect(memoryMock.mock.calls.some(([i]) => i.op === 'folder')).toBe(false)
  })
  function indexedView() {
    const data = sampleView()
    const note = data.entries[0]
    Object.assign(data.knowledge, {
      ready: true,
      account: 'b'.repeat(32),
      instance: 'studio-memory-' + 'e'.repeat(24),
      indexed: 1,
    })
    Object.assign(data.folders[0], { search: true, knowledge: true })
    data.knowledgeItems = [{ id: note.id, version: note.version, state: 'indexed' }]
    data.knowledgeReceipts = [{ id: note.id, version: note.version, confirmed: true }]
    return data
  }
  const toggleSwitch = async (name: string) =>
    act(async () =>
      container!
        .querySelector<HTMLInputElement>('[role=switch][aria-label="未分类 · ' + name + '"]')!
        .click(),
    )
  it('returns to the referenced note without carrying an unconfirmed cloud change', async () => {
    const view = indexedView()
    const second = {
      ...view.entries[0],
      id: crypto.randomUUID(),
      title: '引用目标',
      text: '另一份正文',
    }
    view.entries.push(second)
    await openSync(view)
    await click('1. Agent')
    await toggleSwitch('加入知识库')
    expect(container!.querySelector('.pm-confirm')).not.toBeNull()
    await act(async () => useMemoryLink.setState({ id: second.id }))
    expect(container!.querySelector('.pm-grid article h2')?.textContent).toBe(second.title)
    expect(useMemoryLink.getState().id).toBeUndefined()
    await click('云同步与知识库')
    expect(container!.querySelector('.pm-confirm')).toBeNull()
    expect(memoryMock.mock.calls.some(([i]) => i.op === 'folder')).toBe(false)
  })
  it('withdraws search and knowledge together, drops drafts and rechecks same-revision receipts', async () => {
    vi.useFakeTimers()
    const view = indexedView()
    view.entries[0].version = 2
    view.knowledgeItems![0].version = 2
    view.knowledgeReceipts!.push({ id: view.entries[0].id, version: 2, confirmed: false })
    await openSync(view)
    await click('1. Agent')
    await toggleSwitch('允许 Agent 搜索')
    expect(
      container!.querySelector<HTMLInputElement>('[aria-label="未分类 · 加入知识库"]')?.disabled,
    ).toBe(true)
    expect(container!.textContent).toContain('撤回 1 个副本，另有 1 个版本待核对')
    await click('取消')
    await toggleSwitch('加入知识库')
    await click('3. 手机')
    await click('1. Agent')
    expect(container!.querySelector('.pm-confirm')).toBeNull()
    await toggleSwitch('允许 Agent 搜索')
    const next = structuredClone(view)
    next.knowledgeReceipts![1].confirmed = true
    memoryMock.mockResolvedValue({ view: next })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    await click('确认保存范围')
    expect(container!.textContent).toContain('撤回 2 个副本')
    expect(memoryMock.mock.calls.some(([v]) => v.op === 'folder')).toBe(false)
    const saving = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(saving.promise)
    await click('确认保存范围')
    await click('确认保存范围')
    expect(memoryMock.mock.calls.filter(([v]) => v.op === 'folder')).toHaveLength(1)
    expect(memoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'folder',
        folder: { ...view.folders[0], search: false, knowledge: false },
      }),
    )
    await act(async () => saving.resolve({ view: next }))
  })
  it.each(['unrelated', 'changed', 'removed', 'identity'])(
    'retries only unrelated folder revisions (%s)',
    async (kind) => {
      const view = indexedView()
      const next = structuredClone(view)
      next.revision++
      if (kind === 'changed') next.entries[0].version++
      if (kind === 'removed') next.folders = [{ ...view.folders[0], id: crypto.randomUUID() }]
      if (kind === 'identity')
        next.github.identity = { account: 'alice', accountId: 1, repositoryId: 12 }
      await openSync(view)
      await click('1. Agent')
      await toggleSwitch('加入知识库')
      memoryMock.mockImplementation(async (input) =>
        input.op === 'folder' && input.revision === 3 ? { error: '记忆已变化' } : { view: next },
      )
      await click('确认保存范围')
      expect(memoryMock.mock.calls.filter(([v]) => v.op === 'folder')).toHaveLength(
        kind === 'unrelated' ? 2 : 1,
      )
      if (kind === 'removed') expect(button('确认保存范围').disabled).toBe(true)
      else if (kind !== 'unrelated') expect(container!.textContent).toContain('请重新核对')
    },
  )
  it('separates two backup targets from the enabled-only knowledge scope and preserves a login challenge', async () => {
    const view = indexedView()
    view.entries.push({
      ...view.entries[0],
      id: crypto.randomUUID(),
      enabled: false,
      title: '已停用示例',
    })
    view.repository = view.github.destination = 'alice/backup'
    view.github.origin = 'independent'
    view.github.identity = { account: 'alice', accountId: 1, repositoryId: 12 }
    view.github.absentAt = 1
    view.deploy = {
      account: 'a'.repeat(32),
      step: 4,
      challenge: crypto.randomUUID(),
      name: 'studio-memory-' + 'd'.repeat(24),
      domain: 'example',
      email: 'a@example.org',
      existing: false,
    }
    await openSync(view)
    await toggleSwitch('同步到 GitHub')
    expect(container!.querySelector('.pm-confirm')?.textContent).toContain('同步 2 条（含停用项）')
    await click('3. 手机')
    expect(container!.textContent).toContain('等待本人登录')
    expect(
      container!.querySelector<HTMLInputElement>('[aria-label="未分类 · 同步到阅读页"]')?.disabled,
    ).toBe(true)
    await click('1. Agent')
    await click('3. 手机')
    expect(container!.textContent).toContain('登录验证本人身份')
    expect(memoryMock.mock.calls.some(([v]) => ['folder', 'open', 'deploy'].includes(v.op))).toBe(
      false,
    )
  })
  it('uses the source project, discards late results and jumps from the actual version receipt', async () => {
    const view = indexedView()
    view.workspaces = [
      { id: 'B', path: '/b' },
      { id: 'A', path: '/a' },
    ]
    useOpenProjectsStore.setState({ openProjectPaths: ['/a', '/b'] })
    Object.assign(window.cclinkStudio, {
      workspaceState: {
        getSettings: async () => ({ settings: { type: 'general' }, status: 'saved' }),
      },
    })
    try {
      await openSync(view)
      await click('记忆库')
      expect(container!.textContent).toContain('已索引 · v1')
      await act(async () =>
        useAppPageStore.setState({ memoryReturnTarget: localWorkspaceRef('/a') }),
      )
      await click('管理')
      const project = container!.querySelector<HTMLSelectElement>('[aria-label="测试项目"]')!
      expect(project.title).toBe('/a')
      expect(project.selectedOptions[0].textContent).toBe('a')
      const response = Promise.withResolvers<MemoryReply>()
      memoryMock.mockReturnValueOnce(response.promise)
      await click('周报')
      expect(memoryMock.mock.calls.some(([i]) => i.op === 'searchTest')).toBe(false)
      await click('测试检索')
      expect(memoryMock).toHaveBeenCalledWith({
        op: 'searchTest',
        revision: 3,
        workspace: 'A',
        agent: 'codex',
        query: '周报',
      })
      await act(async () => {
        const select = container!.querySelector<HTMLSelectElement>('[aria-label="测试项目"]')!
        select.value = 'B'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () =>
        response.resolve({
          searchTest: {
            results: [
              {
                id: view.entries[0].id,
                title: '迟到正文',
                version: 1,
                excerpt: 'A',
                folder: '写作',
                via: 'both',
              },
            ],
            cloud: 'ok',
            elapsedMs: 17,
            revision: 3,
          },
        }),
      )
      expect(container!.textContent).not.toContain('迟到正文')
    } finally {
      await act(async () => useOpenProjectsStore.setState({ openProjectPaths: [] }))
    }
  })
  it('refreshes immediately on an invalidation without waiting for the poll and unsubscribes on exit', async () => {
    let notify = () => {}
    const unsubscribe = vi.fn()
    window.cclinkStudio.personalApp.onMemoryChanged = (handler) => {
      notify = handler
      return unsubscribe
    }
    useAppPageStore.getState().openMemory()
    await act(async () =>
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 })),
    )
    const next = sampleView({ revision: 4 })
    next.entries[0].text = 'Agent 更新的正文'
    memoryMock.mockResolvedValue({ view: next })
    await act(async () => notify())
    expect(container!.textContent).toContain('Agent 更新的正文')
    expect(memoryMock).toHaveBeenCalledTimes(2)
    await click('返回工作台')
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('opens symmetrically without personal space, configures independent GitHub repo, and closes on Escape', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/studio/记忆') })
    useAppPageStore.setState({ memoryReturnTarget: localWorkspaceRef('/work/air-app') })
    useAppPageStore.getState().openMemory()
    expect(useAppPageStore.getState().page).toBe('memory')

    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })

    expect(container!.textContent).toContain('个人记忆 / 全部记忆')
    expect(container!.textContent).toContain('← 返回 air-app')
    expect(container!.textContent).toContain('周报先写结论')

    await click('云同步与知识库')
    await click('2. GitHub')
    expect(button('一键新建并绑定').disabled).toBe(false)
    expect(
      container!.querySelector<HTMLInputElement>('[aria-label="未分类 · 同步到 GitHub"]')?.disabled,
    ).toBe(true)
    expect(container!.querySelector<HTMLInputElement>('#pm-repo-name')?.value).toBe('my-memory')
    await click('绑定已有私有仓库')
    expect(listRepos).toHaveBeenCalledOnce()
    expect(container!.querySelector('option[value="alice/private-memory"]')).toBeTruthy()
    await typeRepository('https://github.com/alice/private-memory.git')
    await click('校验并绑定')
    expect(memoryMock).toHaveBeenCalledWith({
      op: 'githubRepo',
      previewId,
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

    await click('＋ 新建记忆')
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
          knowledge: false,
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

  it('creates my-memory by default, keeps errors in the same panel and never offers the diary', async () => {
    const dialog = await openSync(sampleView({ personalRepository: 'alice/my-space' }))
    expect(dialog.textContent).toContain('未绑定独立仓库')
    expect(button('一键新建私有仓库（推荐）').getAttribute('aria-pressed')).toBe('true')
    expect(dialog.textContent).toContain('同名已存在时不会自动复用或覆盖')
    expect(dialog.textContent).toContain('请先新建或绑定独立 GitHub 私有仓库')
    expect(
      container!.querySelector<HTMLInputElement>('[aria-label="未分类 · 同步到 GitHub"]')?.disabled,
    ).toBe(true)
    expect(dialog.textContent).toContain('alice/my-memory')
    expect(dialog.textContent).not.toContain('沿用我的空间仓库')
    expect(dialog.textContent).not.toContain('打开我的空间同步设置')
    memoryMock.mockResolvedValueOnce({ error: '同名仓库已存在' })
    await click('一键新建并绑定')
    expect(memoryMock).toHaveBeenLastCalledWith({
      op: 'githubRepo',
      previewId,
      revision: 3,
      previous: null,
      deleteBranch: false,
      folders: [],
      target: { kind: 'create', account: 'alice', repository: 'my-memory' },
    })
    expect(container!.textContent).toContain('同名仓库已存在')
    await click('绑定已有私有仓库')
    expect(dialog.querySelector('option[value="alice/my-space"]')).toBeNull()
    await typeRepository('ALICE/my-space')
    await click('校验并绑定')
    expect(dialog.textContent).toContain('请选择独立于')
    expect(memoryMock).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])(
    'previews legacy migration within the panel, preserves selections, allows adjustment and cancels without writes (explicit=%s)',
    async (explicit) => {
      const data = legacy()
      if (explicit) data.githubRepository = 'Alice/My-Space'
      else data.personalRepository = undefined
      const dialog = await openSync(data)
      expect(dialog.textContent).toContain('历史沿用「我的空间」')
      expect(dialog.textContent).toContain('不删除原仓库，不改动日记')
      expect(dialog.textContent).not.toMatch(/沿用我的空间仓库|打开我的空间同步设置|立即同步/)
      expect(button('一键剥离并新建独立仓库').classList.contains('primary')).toBe(true)
      expect(button('剥离并绑定已有仓库').classList.contains('primary')).toBe(false)
      expect(button('解绑并剥离')).toBeTruthy()
      await click('剥离并绑定已有仓库')
      expect(dialog.querySelector('#pm-repo-name')?.getAttribute('placeholder')).toContain(
        'https://github.com',
      )
      await click('← 返回')
      await click('一键剥离并新建独立仓库')
      expect(container!.querySelector('.pm-cap')).toBe(dialog)
      expect(dialog.textContent).toContain('不改动 main')
      expect(dialog.textContent).toContain('无需先取消再重选')
      expect(dialog.querySelector<HTMLInputElement>('input[type=radio]')?.checked).toBe(true)
      const folders = dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
      expect(Array.from(folders, (x) => x.checked)).toEqual([true, false])
      await act(async () => folders[0].click())
      await click('取消')
      expect(
        memoryMock.mock.calls.every(([input]) => ['list', 'githubInspect'].includes(input.op)),
      ).toBe(true)
      await click('一键剥离并新建独立仓库')
      await act(async () =>
        dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click(),
      )
      await click('确认新建并剥离迁移')
      expect(memoryMock).toHaveBeenLastCalledWith({
        op: 'githubRepo',
        previewId,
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
    const switched = structuredClone(data)
    switched.revision++
    switched.repository =
      switched.githubRepository =
      switched.github.destination =
        'alice/private-memory'
    switched.github.identity!.repositoryId = 11
    switched.github.head = 'b'.repeat(40)
    switched.github.copies = [{ id: switched.entries[0].id, version: 1, at: 1 }]
    memoryMock.mockResolvedValueOnce({ view: switched })
    await click('确认切换仓库')
    expect(dialog.textContent).toContain('已切换至独立仓库 alice/private-memory')
    expect(memoryMock).toHaveBeenLastCalledWith({
      op: 'githubRepo',
      previewId,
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
      revision: switched.revision,
      previous: switched.repository,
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
      expect(dialog.textContent).toContain('不会回滚新仓库')
      expect(button('GitHub 有 1 个原仓分支待处理').textContent).toContain('alice/my-space')
      expect(useMemoryLink.getState().pendingCount).toBe(1)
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
      expect(dialog.querySelector('[role=status]')?.textContent).toContain(
        action === 'retry'
          ? '已核实原仓 alice/my-space'
          : '已忽略清理提示，可在 GitHub 的 alice/my-space',
      )
      expect(container!.querySelector('.pm-repo-notice')).toBeNull()
      expect(useMemoryLink.getState().pendingCount).toBe(0)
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
    expect(dialog.querySelector('input[type=radio]')).toBeNull()
    expect(dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true)
    expect(memoryMock).toHaveBeenCalledTimes(1)
    await click('确认新建并切换')
    expect(memoryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        previous: null,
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
        origin: 'independent',
        identity: { account: 'alice', accountId: 1, repositoryId: 11 },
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

  it('retains the draft across tabs, refreshes the account on focus and keeps cleanup visible', async () => {
    const view = sampleView({ pendingCleanup: [{ repository: 'alice/archive' }] })
    const dialog = await openSync(view)
    expect(useMemoryLink.getState().pendingCount).toBe(1)
    expect(container!.textContent).toContain('1 个原仓分支待处理')
    await typeRepository('my-draft')
    await click('1. Agent')
    await click('2. GitHub')
    expect(dialog.querySelector<HTMLInputElement>('#pm-repo-name')?.value).toBe('my-draft')
    accountStatus.mockResolvedValueOnce({ username: 'bob', tokenConfigured: true })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(dialog.textContent).toContain('bob/my-memory')
  })

  it('locks the selected list ID and waits for verification of a manually typed URL before binding', async () => {
    vi.useFakeTimers()
    const dialog = await openSync(sampleView())
    await click('绑定已有私有仓库')
    await typeRepository('alice/private-memory')
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({
        parentId: previewId,
        account: 'alice',
        repository: 'alice/private-memory',
        repositoryId: 11,
      }),
    )
    const pending = Promise.withResolvers<MemoryReply>()
    verify.mockReturnValueOnce(pending.promise)
    await typeRepository('https://github.com/team/notes.git')
    expect(button('校验并绑定').disabled).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ parentId: previewId, repository: 'team/notes' }),
    )
    const manualId = '88888888-8888-4888-8888-888888888888'
    await act(async () =>
      pending.resolve({
        githubPreview: { id: manualId, accountId: 1, repositoryId: 23, generation: '1/1' },
      }),
    )
    expect(dialog.textContent).toContain('仓库 ID 23')
    await click('校验并绑定')
    expect(memoryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: 'githubRepo', previewId: manualId }),
    )
  })

  it('does not accept candidates listed under a different account generation', async () => {
    listRepos.mockResolvedValueOnce({
      success: true,
      username: 'alice',
      accountId: 1,
      generation: '1/3',
      repositories: [{ fullName: 'alice/other', repositoryId: 25 }],
    })
    const dialog = await openSync(sampleView())
    await click('绑定已有私有仓库')
    await typeRepository('alice/other')
    expect(dialog.querySelector('option[value="alice/other"]')).toBeNull()
    expect(dialog.textContent).toContain('账号已变化')
    expect(button('校验并绑定').disabled).toBe(true)
  })
  it('blocks a still-open preview on same-login credential replacement until explicitly refreshed', async () => {
    accountStatus.mockResolvedValue({ username: 'alice', tokenConfigured: true, generation: '1/1' })
    const dialog = await openSync(sampleView())
    expect(button('一键新建并绑定').disabled).toBe(false)
    accountStatus.mockResolvedValue({ username: 'alice', tokenConfigured: true, generation: '1/2' })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(button('一键新建并绑定').disabled).toBe(true)
    expect(dialog.textContent).toContain('账号已变化')
    verify.mockResolvedValueOnce({
      githubPreview: { generation: '1/2', accountId: 1, id: previewId },
    })
    await click('重新核对')
    expect(button('一键新建并绑定').disabled).toBe(false)
  })
  it.each(['conflict', 'failed'] as const)(
    'does not show verified copies after a %s recheck',
    async (kind) => {
      const data = legacy()
      data.repository = data.githubRepository = data.github.destination = 'alice/notes'
      data.github.origin = 'independent'
      data.github.head = 'b'.repeat(40)
      data.github.copies = [{ id: data.entries[0].id, version: 1, at: 1 }]
      if (kind === 'failed') data.github.error = '远端分支已变化'
      else data.pendingPersonalRepository = 'Alice/NOTES'
      const dialog = await openSync(data)
      expect(dialog.textContent).not.toContain('已核实 1 条')
      expect(dialog.textContent).toContain(kind === 'failed' ? '待核实' : '已暂停同步')
      if (kind === 'failed') expect(button('重试').disabled).toBe(false)
    },
  )

  it('advances an active migration on a late success without replacing the newer poll snapshot', async () => {
    vi.useFakeTimers()
    const data = legacy()
    const dialog = await openSync(data)
    await click('一键剥离并新建独立仓库')
    const pending = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(pending.promise)
    await click('确认新建并剥离迁移')
    const current = structuredClone(data)
    current.revision = 11
    current.sequence = 3
    current.repository = current.githubRepository = current.github.destination = 'alice/my-memory'
    current.github.identity!.repositoryId = 11
    current.github.head = 'b'.repeat(40)
    current.github.copies = [{ id: current.entries[0].id, version: 1, at: 1 }]
    memoryMock.mockResolvedValueOnce({ view: current })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    await act(async () =>
      pending.resolve({
        view: { ...current, sequence: 2, github: { ...current.github, error: '旧快照' } },
      }),
    )
    expect(dialog.textContent).toContain('已切换至独立仓库 alice/my-memory')
    expect(dialog.textContent).not.toContain('旧快照')
    expect(dialog.textContent).not.toContain('账号或记忆已变化')
    expect(button('更换仓库')).toBeTruthy()
  })

  it('does not starve the first slow list and serializes subsequent polls', async () => {
    vi.useFakeTimers()
    const slow = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(slow.promise)
    useAppPageStore.getState().openMemory()
    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(memoryMock).toHaveBeenCalledOnce()
    await act(async () => slow.resolve({ view: sampleView() }))
    expect(container!.textContent).toContain('周报先写结论')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    expect(memoryMock).toHaveBeenCalledTimes(2)
  })

  it.each(['error', 'success'])(
    'isolates late %s after progress polling and leaving the panel',
    async (outcome) => {
      vi.useFakeTimers()
      const data = legacy()
      const dialog = await openSync(data)
      await click('一键剥离并新建独立仓库')
      expect(dialog.textContent).toContain('先给结论再列阻塞项')
      const pending = Promise.withResolvers<MemoryReply>()
      memoryMock.mockReturnValueOnce(pending.promise)
      await click('确认新建并剥离迁移')
      expect(dialog.textContent).toContain('返回记忆库并在后台继续')
      memoryMock.mockResolvedValueOnce({
        view: {
          ...data,
          sequence: 5,
          githubProgress: {
            stage: 2,
            previous: data.repository!,
            target: 'alice/my-memory',
            create: true,
            deleteBranch: true,
            folders: 1,
            entries: 1,
          },
        },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(dialog.querySelector('[aria-current=step]')?.textContent).toContain('阶段 2/3')
      await click('返回记忆库并在后台继续')
      memoryMock.mockResolvedValueOnce({ view: { ...data, revision: 5, sequence: 7 } })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500)
      })
      await click('云同步与知识库')
      await click('1. Agent')
      await act(async () =>
        pending.resolve(
          outcome === 'error'
            ? { error: '迟到的迁移错误' }
            : { view: sampleView({ sequence: 6, revision: 4, entries: [] }) },
        ),
      )
      expect(container!.textContent).not.toContain('迟到的迁移错误')
      await click('记忆库')
      expect(container!.textContent).toContain('周报先写结论')
    },
  )

  it('previews default branch protection and allows retaining the branch', async () => {
    const dialog = await openSync(legacy())
    memoryMock.mockResolvedValueOnce({ defaultBranch: true })
    await click('解绑并剥离')
    expect(dialog.textContent).toContain('默认分支，暂不能删除')
    expect(dialog.querySelector<HTMLInputElement>('input[type=radio]')!.disabled).toBe(true)
    await click('确认解绑')
    expect(memoryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: null, deleteBranch: false }),
    )
  })

  it('keeps both inputs across modes, back and sync tabs, using a single named, focused panel', async () => {
    const dialog = await openSync(legacy())
    const checkTitle = (expected: string) => {
      expect(container!.querySelectorAll('dialog')).toHaveLength(0)
      expect(container!.querySelector('.pm-cap')).toBe(dialog)
      const heading = dialog.querySelector('.pm-dialog-head h3')
      expect(heading?.textContent).toBe(expected)
      expect(document.activeElement).toBe(heading)
    }
    checkTitle('GitHub 私有备份')
    await click('一键剥离并新建独立仓库')
    checkTitle('一键剥离并新建独立仓库')
    expect(dialog.textContent).toMatch(/1. 目标新仓库.*2. 保留并迁移.*3. 原仓库/)
    expect(dialog.querySelectorAll('.pm-migration-folder > details')).toHaveLength(1)
    expect(dialog.querySelector('.pm-migration-folder summary')?.getAttribute('aria-label')).toBe(
      '查看「未分类」的 1 条记忆',
    )
    await typeRepository('notes-work')
    await click('绑定已有私有仓库')
    const select = dialog.querySelector('select')!
    expect(Array.from(select.options, (o) => o.value)).toEqual(['', 'alice/private-memory'])
    await act(async () => {
      select.value = 'alice/private-memory'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ repository: 'alice/private-memory', repositoryId: 11 }),
    )
    const input = () => dialog.querySelector<HTMLInputElement>('#pm-repo-name')!
    expect(input().value).toBe('alice/private-memory')
    await act(async () => dialog.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click())
    expect(dialog.textContent).not.toContain('剥离')
    expect(button('确认切换仓库').disabled).toBe(false)
    await click('一键新建私有仓库')
    expect(input().value).toBe('notes-work')
    expect(dialog.textContent).not.toContain('剥离')
    await click('← 返回')
    checkTitle('GitHub 私有备份')
    await click('1. Agent')
    await click('2. GitHub')
    await click('剥离并绑定已有仓库')
    checkTitle('剥离并绑定已有私有仓库')
    expect(input().value).toBe('alice/private-memory')
    await click('一键新建私有仓库')
    expect(input().value).toBe('notes-work')
    expect(dialog.querySelector<HTMLInputElement>('input[type=radio]')?.checked).toBe(true)
    expect(memoryMock.mock.calls.some(([r]) => r.op === 'githubRepo')).toBe(false)
  })

  it.each(['alice', 'bob'])(
    'restores a draft after GitHub settings only for the same account (%s)',
    async (username) => {
      await openSync(sampleView())
      await typeRepository('my-draft')
      await click('配置 GitHub 连接')
      expect(useAppPageStore.getState().page).toBe('settings')
      accountStatus.mockResolvedValue({ username, tokenConfigured: true })
      await act(async () => useAppPageStore.getState().openMemory())
      await click('云同步与知识库')
      await click('2. GitHub')
      expect(container!.querySelector<HTMLInputElement>('#pm-repo-name')?.value).toBe(
        username === 'alice' ? 'my-draft' : 'my-memory',
      )
      expect(useMemoryLink.getState().settingsReturnDraft).toBeUndefined()
      expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ account: username }))
    },
  )

  it('suggests my-memory-2 on replacement and blocks invalid, current and pending targets inline', async () => {
    const view = legacy()
    view.repository = view.githubRepository = view.github.destination = 'alice/My-Memory'
    view.pendingCleanup = [{ repository: 'alice/private-memory' }]
    const dialog = await openSync(view)
    await click('更换仓库')
    expect(dialog.querySelector<HTMLInputElement>('#pm-repo-name')?.value).toBe('my-memory-2')
    expect(dialog.textContent).toContain('alice/my-memory-2')
    await typeRepository('my-memory')
    expect(dialog.textContent).toContain('新目标仓库与当前仓库相同')
    expect(button('确认新建并剥离迁移').disabled).toBe(true)
    await typeRepository('invalid/name')
    expect(dialog.querySelector('#pm-repo-name')?.getAttribute('aria-invalid')).toBe('true')
    expect(dialog.textContent).not.toContain('alice/invalid/name')
    await click('绑定已有私有仓库')
    expect(dialog.textContent).toContain('没有可选的私有仓库')
    await typeRepository('https://github.com/ALICE/private-memory.git')
    expect(button('确认切换并剥离迁移').disabled).toBe(true)
    expect(dialog.textContent).toContain('该仓库仍待清理')
    expect(verify).toHaveBeenCalledOnce()
  })

  it('keeps manual verification usable after a failed repository list and rejects unverified inputs', async () => {
    vi.useFakeTimers()
    listRepos.mockRejectedValueOnce(Error('offline'))
    const dialog = await openSync(sampleView())
    await click('绑定已有私有仓库')
    expect(dialog.textContent).toContain('未能获取仓库列表，可手动输入')
    await typeRepository('https://example.org/alice/test')
    expect(dialog.textContent).toContain('请输入或选择有效的 GitHub 私有仓库')
    expect(button('校验并绑定').disabled).toBe(true)
    verify.mockResolvedValueOnce({ error: '仓库不是私有仓库' })
    await typeRepository('alice/public')
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(dialog.textContent).toContain('仓库不是私有仓库')
    expect(button('校验并绑定').disabled).toBe(true)
    await typeRepository('team/private')
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(dialog.textContent).not.toContain('仓库不是私有仓库')
    expect(button('校验并绑定').disabled).toBe(false)
    expect(memoryMock).toHaveBeenCalledTimes(1)
  })

  it('distinguishes an unavailable account service from missing Git and recovers on focus', async () => {
    accountStatus.mockRejectedValueOnce(Error('offline'))
    const dialog = await openSync(sampleView())
    expect(dialog.textContent).toContain('暂时无法读取 GitHub 连接')
    expect(dialog.textContent).not.toContain('请先安装')
    expect(button('配置 GitHub 连接').disabled).toBe(false)
    accountStatus.mockResolvedValueOnce({
      username: 'alice',
      tokenConfigured: true,
      gitAvailable: false,
    })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(button('一键新建并绑定').disabled).toBe(true)
    expect(dialog.textContent).toContain('Git 不可用')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(button('一键新建并绑定').disabled).toBe(false)
  })

  it('keeps the background request visible before the first poll and reports a failed first step', async () => {
    const data = legacy()
    await openSync(data)
    await click('一键剥离并新建独立仓库')
    const change = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(change.promise)
    await click('确认新建并剥离迁移')
    await click('返回记忆库并在后台继续')
    expect(container!.querySelector('dialog')).toBeNull()
    await click('正在切换记忆仓库')
    const dialog = container!.querySelector('.pm-cap')!
    expect(dialog.querySelector('[aria-current=step]')?.textContent).toContain('阶段 1/3')
    expect(dialog.querySelectorAll('.pm-repo-card')).toHaveLength(3)
    await act(async () => change.resolve({ error: '同名仓库已存在' }))
    expect(container!.textContent).toContain('同名仓库已存在')
    expect(dialog.textContent).toContain('历史沿用「我的空间」')
    await click('记忆库')
    expect(container!.querySelector('article')?.textContent).toContain('alice/my-space')
  })

  it('follows actual stages without stealing focus and updates detail, counts, badge and actions together', async () => {
    vi.useFakeTimers()
    const old = legacy()
    const dialog = await openSync(old)
    await click('一键剥离并新建独立仓库')
    const change = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(change.promise)
    await click('确认新建并剥离迁移')
    const close = button('返回记忆库并在后台继续')
    close.focus()
    const next = structuredClone(old)
    next.revision++
    next.repository = next.githubRepository = next.github.destination = 'alice/my-memory'
    next.github.origin = 'independent'
    next.github.identity!.repositoryId = 11
    for (const stage of [2, 3] as const) {
      if (stage === 3) {
        next.github.head = 'b'.repeat(40)
        next.github.copies = [{ id: next.entries[0].id, version: 1, at: 1 }]
      }
      memoryMock.mockResolvedValueOnce({
        view: {
          ...structuredClone(next),
          sequence: stage,
          githubProgress: {
            stage,
            previous: old.repository!,
            target: next.repository,
            create: true,
            deleteBranch: true,
            folders: 1,
            entries: 1,
          },
        },
      })
      await act(async () => vi.advanceTimersByTimeAsync(500))
      expect(dialog.querySelector('[aria-current=step]')?.textContent).toContain(
        '阶段 ' + stage + '/3',
      )
      expect(document.activeElement).toBe(close)
    }
    await act(async () => change.resolve({ view: { ...next, sequence: 4 } }))
    expect(dialog.textContent).toContain('独立记忆仓库')
    expect(dialog.textContent).toContain('已核实 1 条')
    expect(container!.querySelector('.pm-page > small')?.textContent).toContain('GitHub 回执 1')
    expect(useMemoryLink.getState().pendingCount).toBe(0)
    expect(button('更换仓库（可一键新建）').disabled).toBe(false)
    expect(button('配置 GitHub 连接').disabled).toBe(false)
    expect(button('解绑仓库').disabled).toBe(false)
    await click('记忆库')
    expect(container!.querySelector('article')?.textContent).toContain(
      'alice/my-memory · 独立私有仓库',
    )
    expect(container!.querySelector('article')?.textContent).not.toContain('alice/my-space')
  })

  it('never claims a failed retry deleted the old branch and allows manual handling', async () => {
    const dialog = await openSync(sampleView({ pendingCleanup: [{ repository: 'alice/archive' }] }))
    memoryMock.mockResolvedValueOnce({ error: '网络中断，请重试' })
    await click('重试删除原仓分支')
    expect(container!.textContent).toContain('网络中断，请重试')
    expect(dialog.textContent).not.toContain('已移除')
    expect(button('忽略，我自行在 GitHub 处理').disabled).toBe(false)
    expect(useMemoryLink.getState().pendingCount).toBe(1)
    memoryMock.mockResolvedValueOnce({ view: sampleView() })
    await click('忽略，我自行在 GitHub 处理')
    expect(dialog.textContent).toContain('已忽略清理提示')
    expect(container!.textContent).not.toContain('网络中断')
    expect(useMemoryLink.getState().pendingCount).toBe(0)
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
  const cloudA = 'a'.repeat(32)
  const cloudB = 'b'.repeat(32)
  const cloudAccounts = (...ids: string[]) => ({
    items: [],
    accounts: ids.map((account) => ({
      account,
      alias: account.slice(-6),
      configured: true,
      verified: new Date(1).toISOString(),
      projects: 0,
      access: ['AISearch'],
    })),
  })
  const denied = (account: string): CloudResult => ({
    ok: false,
    code: 'permission',
    error: '验证请求被拒',
    checks: {
      account,
      checkedAt: 2,
      AISearch: 'denied',
      accessOrg: 'readable',
      accessApps: 'unknown',
      Worker: 'unknown',
      D1: 'unknown',
      Pages: 'unknown',
    },
  })
  const openConnection = async (accounts: string[], result: Promise<CloudResult>) => {
    Object.assign(window.cclinkStudio, {
      credentials: { getStatus: async () => ({ status: 'ready' }) },
    })
    window.cclinkStudio.cloudServices.settings = async (input) =>
      input.action === 'list' ? { ok: true, value: cloudAccounts(...accounts) } : result
    await openSync(sampleView())
    await click('1. Agent')
    await click(accounts.length ? '管理连接' : '连接 Cloudflare')
  }
  const fillConnection = async (selector: string, value: string) =>
    act(async () => {
      const el = container!.querySelector<HTMLInputElement>('dialog input' + selector)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })

  it.each([false, true])(
    'ignores a late verification after closing the dialog (choose B: %s)',
    async (change) => {
      const saved = Promise.withResolvers<CloudResult>()
      await openConnection([cloudA, cloudB], saved.promise)
      const select = container!.querySelector<HTMLSelectElement>('dialog select')!
      await act(async () => {
        select.value = cloudA
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await click('验证连接')
      await click('关闭')
      const preferred = container!.querySelector<HTMLSelectElement>('.pm-connections select')!
      if (change)
        await act(async () => {
          preferred.value = cloudB
          preferred.dispatchEvent(new Event('change', { bubbles: true }))
        })
      await act(async () => saved.resolve({ ok: true, value: cloudAccounts(cloudA, cloudB) }))
      expect(preferred.value).toBe(change ? cloudB : '')
      if (change) {
        await click('一键启用知识库')
        expect(memoryMock).toHaveBeenCalledWith({ op: 'knowledge', account: cloudB, revision: 3 })
      } else expect(button('一键启用知识库').disabled).toBe(true)
    },
  )

  it('refreshes a newly added account without silently selecting it after close', async () => {
    const saved = Promise.withResolvers<CloudResult>()
    const accounts: string[] = []
    await openConnection(accounts, saved.promise)
    await fillConnection('[placeholder*="星河"]', 'test')
    await fillConnection('[placeholder*="Account ID"]', cloudA)
    await fillConnection('[type=password]', 'fixture-only')
    await click('保存并验证')
    await click('关闭')
    accounts.push(cloudA)
    await act(async () => saved.resolve({ ok: true, value: cloudAccounts(cloudA) }))
    expect(container!.querySelector('.pm-connections')!.textContent).toContain('aaaaaa')
    expect(button('一键启用知识库').disabled).toBe(true)
    expect(container!.querySelector<HTMLSelectElement>('.pm-connections select')?.value).toBe('')
  })

  it.each([false, true])(
    'drops failed verification evidence on account edit or mismatched response (mismatch: %s)',
    async (mismatch) => {
      await openConnection([], Promise.resolve(denied(mismatch ? cloudB : cloudA)))
      await fillConnection('[placeholder*="星河"]', 'test')
      await fillConnection('[placeholder*="Account ID"]', cloudA)
      await fillConnection('[type=password]', 'fixture-only')
      await click('保存并验证')
      if (!mismatch) {
        expect(container!.querySelector('dialog')!.textContent).toContain('Access 组织 可读')
        await fillConnection('[placeholder*="Account ID"]', cloudB)
        expect(container!.querySelector('dialog')!.textContent).not.toContain('验证请求被拒')
      }
      expect(container!.querySelector('dialog .cf-checks')).toBeNull()
    },
  )

  it.each([false, true])(
    'updates the connection evidence only for a saved token recheck (rotation: %s)',
    async (rotate) => {
      await openConnection([cloudA], Promise.resolve(denied(cloudA)))
      if (rotate) await fillConnection('[type=password]', 'fixture-replacement')
      await click(rotate ? '保存并验证' : '验证连接')
      expect(container!.querySelector('dialog')!.textContent).toContain('AI Search 读取被拒')
      await click('关闭')
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(container!.querySelector('.pm-connections')!.textContent).toContain(
        rotate ? 'AI Search 可读' : 'AI Search 读取被拒',
      )
    },
  )

  it('reuses recheck evidence on reopen only for the same saved credential', async () => {
    await openConnection([cloudA], Promise.resolve(denied(cloudA)))
    await click('验证连接')
    await click('关闭')
    await click('管理连接')
    expect(container!.querySelector('dialog .cf-checks')!.textContent).toContain(
      'AI Search 读取被拒',
    )
    await click('关闭')
    const value = cloudAccounts(cloudA)
    value.accounts[0].verified = new Date(3).toISOString()
    window.cclinkStudio.cloudServices.settings = async () => ({ ok: true, value })
    await click('管理连接')
    expect(container!.querySelector('dialog .cf-checks')!.textContent).toContain('AI Search 可读')
  })

  it('hides the GitHub draft while offline and restores it only for the verified login', async () => {
    const dialog = await openSync(sampleView())
    await click('绑定已有私有仓库')
    await typeRepository('alice/private-memory')
    verify.mockClear()
    accountStatus.mockRejectedValueOnce(Error('offline'))
    const focus = async () =>
      act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
    await focus()
    expect(dialog.querySelector('#pm-repo-name')).toBeNull()
    expect(verify).not.toHaveBeenCalled()
    await focus()
    expect(dialog.querySelector<HTMLInputElement>('#pm-repo-name')?.value).toBe(
      'alice/private-memory',
    )
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ account: 'alice', repository: 'alice/private-memory' }),
    )
  })

  it('retains GitHub confirmation results across a concurrent phone preview', async () => {
    const view = legacy()
    view.deploy = {
      account: cloudA,
      step: 5,
      name: 'studio-memory-' + 'd'.repeat(24),
      domain: 'example',
      email: 'a@example.org',
      existing: false,
    }
    await openSync(view)
    await click('解绑并剥离')
    const pending = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(pending.promise)
    await click('确认解绑')
    memoryMock.mockResolvedValueOnce({ error: '阅读页打开失败' })
    await click('手机只读预览')
    expect(memoryMock).toHaveBeenCalledWith({ op: 'open' })
    await act(async () =>
      pending.resolve({ view: sampleView({ revision: view.revision + 1, deploy: view.deploy }) }),
    )
    expect(container!.textContent).not.toContain('账号或记忆已变化')
    expect(container!.textContent).toContain('已解绑 alice/my-space')
    expect(container!.textContent).toContain('阅读页打开失败')
    await click('手机只读预览')
    expect(container!.textContent).not.toContain('阅读页打开失败')
  })

  it('never previews the previous private address after changing accounts via global settings', async () => {
    vi.useFakeTimers()
    await openSync(sampleView())
    await click('绑定已有私有仓库')
    await typeRepository('alice/private-memory')
    await click('记忆库')
    await act(async () => {
      root!.render(<PersonalMemoryPanel suspended sidebarVisible sidebarWidth={240} />)
      useAppPageStore.getState().openSettings('connections:github')
    })
    accountStatus.mockResolvedValue({ username: 'bob', tokenConfigured: true })
    listRepos.mockResolvedValue({
      success: true,
      username: 'bob',
      accountId: 1,
      generation: '1/1',
      repositories: [],
    })
    verify.mockClear()
    await act(async () => useAppPageStore.getState().openMemory())
    await click('云同步与知识库')
    await click('2. GitHub')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(verify.mock.calls.some(([i]) => i.account === 'bob' && !!i.repository)).toBe(false)
    expect(container!.querySelector<HTMLInputElement>('#pm-repo-name')!.value).toBe('my-memory')
  })

  it('sends the displayed receipt set and requires fresh confirmation after a mid-poll upload', async () => {
    const view = indexedView()
    const latest = structuredClone(view)
    view.knowledgeReceipts = []
    view.knowledgeItems![0].state = 'processing'
    await openSync(view)
    await click('1. Agent')
    await toggleSwitch('加入知识库')
    memoryMock.mockResolvedValueOnce({ error: '记忆已变化' }).mockResolvedValue({ view: latest })
    await click('确认保存范围')
    const calls = () => memoryMock.mock.calls.filter(([i]) => i.op === 'folder')
    expect(calls()).toHaveLength(1)
    expect(calls()[0][0]).toMatchObject({ impact: { knowledgeReceipts: [] } })
    expect(container!.querySelector('.pm-confirm')!.textContent).toContain('撤回 1 个副本')
    await click('确认保存范围')
    expect(calls()[1][0]).toMatchObject({ impact: { knowledgeReceipts: latest.knowledgeReceipts } })
  })

  it.each([false, true])(
    'requires manual review on rejected impact even if the receipt set changes back (retry: %s)',
    async (retry) => {
      const view = indexedView()
      await openSync(view)
      await click('1. Agent')
      await toggleSwitch('加入知识库')
      if (retry) {
        memoryMock
          .mockResolvedValueOnce({ error: '记忆已变化' })
          .mockResolvedValueOnce({ view: { ...view, revision: 4 } })
      }
      memoryMock
        .mockResolvedValueOnce({ error: '记忆已变化，请重新核对文件夹影响范围' })
        .mockResolvedValue({ view: { ...view, revision: retry ? 4 : 3 } })
      await click('确认保存范围')
      expect(container!.querySelector('.pm-confirm')?.textContent).toContain('请重新核对')
      expect(memoryMock.mock.calls.filter(([i]) => i.op === 'folder')).toHaveLength(retry ? 2 : 1)
    },
  )

  it('keeps the unbind receipt when viewing progress on the same tab', async () => {
    const view = legacy()
    await openSync(view)
    await click('解绑并剥离')
    const pending = Promise.withResolvers<MemoryReply>()
    memoryMock.mockReturnValueOnce(pending.promise)
    await click('确认解绑')
    await click('正在解绑记忆仓库')
    await act(async () => pending.resolve({ view: sampleView({ revision: view.revision + 1 }) }))
    expect(container!.textContent).not.toContain('账号或记忆已变化')
    expect(container!.textContent).toContain('已解绑 alice/my-space')
  })

  it.each([true, false])(
    'explains local-only legacy deselection with known destination: %s',
    async (known) => {
      const view = legacy()
      if (!known) view.repository = view.github.destination = undefined
      view.github.copies.push({ id: view.entries[0].id, version: 1, at: 1 })
      await openSync(view)
      await toggleSwitch('同步到 GitHub')
      const impact = container!.querySelector('.pm-confirm')!.textContent
      expect(impact).toContain('仅取消本机选择，原仓副本需另行处理')
      expect(impact).not.toMatch(/undefined|撤回 1 条/)
    },
  )

  it.each(['github', 'cloudflare'] as const)(
    'groups %s differences once per snapshot across folder toggles',
    async (purpose) => {
      const data = legacy()
      data.github.destination = data.githubRepository = data.repository = 'alice/independent'
      data.github.origin = 'independent'
      data.folders[0][purpose] = true
      data.entries.push({ ...data.entries[0], folder: data.folders[1].id, id: crypto.randomUUID() })
      data[purpose].pending = data.entries.map((e) => e.id)
      const remaining = vi.spyOn(memoryShared, 'remaining')
      try {
        await act(async () => {
          root!.render(<FolderMatrix data={data} purpose={purpose} run={async () => true} />)
        })
        const rows = container!.querySelectorAll('[role=row]')
        expect(rows[1].textContent).toContain('待同步 1')
        expect(rows[2].textContent).toContain('待撤回 1')
        await toggleSwitch('允许 Agent 搜索')
        expect(remaining).toHaveBeenCalledTimes(1)
      } finally {
        remaining.mockRestore()
      }
    },
  )

  it('shows deployment failure ahead of a retained login challenge', async () => {
    const data = sampleView({
      deploy: {
        account: cloudA,
        step: 4,
        error: '验证超时',
        challenge: crypto.randomUUID(),
        name: 'studio-memory-' + 'd'.repeat(24),
        email: 'a@example.org',
        existing: false,
      },
    })
    await openSync(data)
    const status = button('3. 手机').textContent
    expect(status).toContain('失败')
    expect(status).not.toContain('等待本人登录')
  })
})
