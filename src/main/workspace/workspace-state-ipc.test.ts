import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
}))

const mockPath = vi.hoisted(() => vi.fn<() => string>())
vi.mock('electron', () => ({ ipcMain: mockIpcMain, app: { getPath: mockPath } }))

import { registerWorkspaceStateIpc } from './workspace-state-ipc'

describe('registerWorkspaceStateIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
  })

  it('binds bounded archive inspection to the trusted active local project without a renderer path', async () => {
    const sender = { id: 20 }
    const inspectArchived = vi.fn(async () => [])
    const active = { ref: { kind: 'local', path: '/allowed' }, generation: 4 }
    registerWorkspaceStateIpc(
      { ...createService(), getActivation: () => active, inspectArchived } as never,
      createGuard(sender) as never,
      undefined,
      { canActivateWorkspace: (_id: number, path: string) => path === '/allowed' } as never,
    )
    const inspect = mockIpcMain.handlers.get('workspaceState:inspectArchived')!
    expect(() => inspect({ sender: {} }, 4, 'owner', ['a'])).toThrow('untrusted')
    expect(() => inspect({ sender }, '/outside', 'owner', ['a'])).toThrow()
    expect(() => inspect({ sender }, 4, 'owner', Array(101).fill('a'))).toThrow()
    await expect(inspect({ sender }, 3, 'owner', ['a'])).rejects.toThrow('切换')
    await inspect({ sender }, 4, 'owner', ['a', 'a'])
    expect(inspectArchived).toHaveBeenCalledExactlyOnceWith(active, 'owner', ['a'])
  })

  it('restricts entry inspection and creation previews to the trusted renderer and authorized roots', () => {
    const sender = { id: 17 }
    const inspectWorkspaceEntry = vi.fn()
    const previewWorkspaceDestination = vi.fn()
    registerWorkspaceStateIpc(
      { ...createService(), inspectWorkspaceEntry, previewWorkspaceDestination } as never,
      createGuard(sender) as never,
      undefined,
      { canActivateWorkspace: (_id: number, path: string) => path === '/allowed' } as never,
    )
    const preview = mockIpcMain.handlers.get('workspaceState:previewWorkspaceDestination')!
    const inspect = mockIpcMain.handlers.get('workspaceState:inspectWorkspaceEntry')!
    expect(() => preview({ sender: { id: 18 } }, '/allowed', 'name')).toThrow('untrusted')
    expect(() => inspect({ sender }, '/outside')).toThrow('已授权')
    expect(() => preview({ sender }, '/outside', 'name')).toThrow('已授权')
    expect(() => preview({ sender }, '/allowed', '../escape')).toThrow()
    expect(inspectWorkspaceEntry).not.toHaveBeenCalled()
    expect(previewWorkspaceDestination).not.toHaveBeenCalled()
  })

  it('returns null for a persisted projectStrip path that is missing on disk even after it is unregistered, while still rejecting existing unauthorized paths', async () => {
    const { mkdir, mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'cclink-ipc-missing-'))
    const missing = join(dir, 'renamed-away')
    const existing = join(dir, 'still-here')
    await mkdir(existing, { recursive: true })
    try {
      const sender = { id: 19 }
      const inspectWorkspaceEntry = vi.fn()
      registerWorkspaceStateIpc(
        {
          ...createService(),
          inspectWorkspaceEntry,
          isPersistedProjectStripPath: (path: string) => path === missing || path === existing,
        } as never,
        createGuard(sender) as never,
        undefined,
        { canActivateWorkspace: () => false } as never,
      )
      const inspect = mockIpcMain.handlers.get('workspaceState:inspectWorkspaceEntry')!
      await expect(inspect({ sender }, missing)).resolves.toBeNull()
      await expect(inspect({ sender }, existing)).rejects.toThrow('已授权')
      expect(() => inspect({ sender }, '/unlisted-outside')).toThrow('已授权')
      expect(inspectWorkspaceEntry).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('guards relative diary settings and removal of linked tasks before writing', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const source = {
      version: 1,
      workspacePath: '/diary',
      projectId: 'original',
      directory: '日记',
      timezone: 'Asia/Shanghai',
      taskIds: [id],
    }
    const service = {
      ...createService(),
      getWorkspaceSettings: vi.fn(async () => ({
        settings: {
          version: 1,
          name: '日记',
          type: 'diary',
          diary: {
            directory: source.directory,
            timezone: source.timezone,
            taskIds: source.taskIds,
          },
        },
      })),
      getLocalProjectId: vi.fn(async () => 'original'),
      saveWorkspaceSettings: vi.fn(async () => ({})),
    }
    const guard = vi.fn(async () => {
      throw Error('任务仍启用')
    })
    registerWorkspaceStateIpc(
      service as never,
      createGuard('trusted') as never,
      undefined,
      undefined,
      undefined,
      guard,
    )
    const save = mockIpcMain.handlers.get('workspaceState:saveSettings')!
    await expect(
      save(
        { sender: 'trusted' },
        {
          workspacePath: '/diary',
          revision: null,
          settings: {
            version: 1,
            name: '日记',
            type: 'diary',
            diary: { directory: '另一个目录', timezone: source.timezone, taskIds: [id] },
          },
        },
      ),
    ).rejects.toThrow('任务仍启用')
    expect(service.saveWorkspaceSettings).not.toHaveBeenCalled()
    await expect(
      mockIpcMain.handlers.get('workspaceState:setSection')!(
        { sender: 'trusted' },
        '/diary',
        'personalDiarySource',
        { ...source, taskIds: [] },
        null,
      ),
    ).resolves.toMatchObject({ success: false })
    expect(service.setSection).not.toHaveBeenCalled()
    await save(
      { sender: 'trusted' },
      {
        workspacePath: '/diary',
        revision: null,
        settings: {
          version: 1,
          name: '新显示名称',
          type: 'diary',
          diary: { directory: source.directory, timezone: source.timezone, taskIds: [id] },
        },
      },
    )
    expect(service.saveWorkspaceSettings).toHaveBeenCalledOnce()
  })

  it('settles only the timed-out sender request and fences its late directory validation', async () => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const sender = { id: 1 }
    const service = {
      ...createService(),
      settleCompanyActivation: async () => {},
      getActivation: () => activationRequest.expected,
      setActiveLocalWorkspace: vi.fn(async (_path, _remote, _request, current) => {
        await wait
        if (!current()) throw Error('expired')
        return { generation: 2, workspacePath: '/b' }
      }),
    }
    const files = {
      canActivateWorkspace: vi.fn(() => true),
      consumeWorkspaceActivation: vi.fn(() => true),
    }
    registerWorkspaceStateIpc(
      service as never,
      createGuard(sender) as never,
      undefined,
      files as never,
    )
    const pending = mockIpcMain.handlers.get('workspaceState:setActiveLocalWorkspace')!(
      { sender },
      '/b',
      'selection',
      activationRequest,
    )
    expect(
      await mockIpcMain.handlers.get('workspaceState:getActivation')!(
        { sender },
        activationRequest.requestId,
      ),
    ).toEqual(activationRequest.expected)
    release()
    await expect(pending).resolves.toMatchObject({ success: false, error: 'expired' })
    expect(files.consumeWorkspaceActivation).not.toHaveBeenCalled()
    expect(service.setActiveLocalWorkspace).toHaveBeenCalledOnce()
  })

  it('keeps the committed selection and retries only the startup preference', async () => {
    const service = createService()
    const settings = {
      set: vi.fn().mockRejectedValueOnce(Error('disk full')).mockResolvedValue({}),
    }
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never, settings as never)
    const result = await mockIpcMain.handlers.get('workspaceState:setActiveLocalWorkspace')!(
      { sender: 'trusted' },
      '/private/tmp/project',
      'selection',
      activationRequest,
    )
    expect(result).toMatchObject({
      success: true,
      preferencePending: true,
      activeWorkspace: { generation: 2 },
    })
    await vi.waitFor(() => expect(settings.set).toHaveBeenCalledTimes(2))
    expect(service.setActiveLocalWorkspace).toHaveBeenCalledOnce()
  })

  it('does not overwrite remembered intent when startup falls back to global', async () => {
    const service = createService()
    const settings = { set: vi.fn(), getAll: () => ({ defaultWorkspacePath: '' }) }
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never, settings as never)
    await mockIpcMain.handlers.get('workspaceState:setActiveLocalWorkspace')!(
      { sender: 'trusted' },
      null,
      'restore',
      activationRequest,
    )
    expect(settings.set).not.toHaveBeenCalled()
  })

  it('keeps an initialized personal space retryable after binding failure without granting a new root', async () => {
    const service = createService()
    const sender = { id: 31 }
    const settings = {
      getAll: () => ({ defaultWorkspacePath: '' }),
      set: vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue({}),
    }
    const files = { registerKnownWorkspaces: vi.fn(), registerPickerSelection: vi.fn() }
    registerWorkspaceStateIpc(
      service as never,
      createGuard(sender) as never,
      settings as never,
      files as never,
    )
    service.ensurePersonalSpace.mockRejectedValueOnce(new Error('disk full'))
    const ensure = mockIpcMain.handlers.get('workspaceState:ensureDefaultWorkspace')!
    await expect(ensure({ sender })).resolves.toMatchObject({
      success: false,
      errorCode: 'DEFAULT_WORKSPACE_UNAVAILABLE',
    })
    expect(files.registerKnownWorkspaces).not.toHaveBeenCalled()
    await expect(ensure({ sender })).resolves.toMatchObject({
      success: true,
      workspacePath: '/default',
    })
    expect(files.registerKnownWorkspaces).toHaveBeenCalledWith(31, ['/default'])
    // ADR 0052: project roots never get a timed picker grant.
    expect(files.registerPickerSelection).not.toHaveBeenCalled()
    expect(() => ensure({ sender: 'other' })).toThrow('untrusted')
  })

  it('no longer lets the renderer point My Space at another folder', () => {
    registerWorkspaceStateIpc(createService() as never, createGuard('trusted') as never)
    expect(mockIpcMain.handlers.has('workspaceState:setDefaultWorkspace')).toBe(false)
    expect(mockIpcMain.handlers.has('workspaceState:confirmDiaryRoot')).toBe(false)
    expect(mockIpcMain.handlers.has('workspaceState:relocatePersonalSpace')).toBe(false)
  })

  it('rejects an untrusted sender before reading persistent state', () => {
    const service = createService()
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never)

    expect(() =>
      mockIpcMain.handlers.get('workspaceState:get')?.({ sender: 'other' }, null, null),
    ).toThrow('untrusted')
    expect(service.getSnapshot).not.toHaveBeenCalled()
  })

  it('rejects unknown sections and oversized state before writing', async () => {
    const service = createService()
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never)
    const setSection = mockIpcMain.handlers.get('workspaceState:setSection')!

    await expect(
      setSection({ sender: 'trusted' }, '/tmp/project', 'arbitrary', {}, null),
    ).resolves.toMatchObject({ success: false })
    await expect(
      setSection(
        { sender: 'trusted' },
        '/tmp/project',
        'layout',
        { content: 'x'.repeat(5 * 1024 * 1024 + 1) },
        null,
      ),
    ).resolves.toEqual({
      success: false,
      error: '保存 layout 失败：工作空间状态 JSON 超过大小限制',
      errorCode: 'workspace_flush_failed',
    })
    await expect(
      setSection(
        { sender: 'trusted' },
        '/tmp/project',
        'agentConversations',
        { content: 'x'.repeat(32 * 1024 * 1024 + 1) },
        null,
      ),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'agent_conversations_too_large',
    })
    expect(service.setSection).not.toHaveBeenCalled()
  })

  it('accepts Agent conversation history above the generic workspace section limit', async () => {
    const service = createService()
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never)
    const value = { content: 'x'.repeat(6 * 1024 * 1024) }

    await expect(
      mockIpcMain.handlers.get('workspaceState:setSection')?.(
        { sender: 'trusted' },
        '/tmp/project',
        'agentConversations',
        value,
        null,
      ),
    ).resolves.toEqual({ success: true })
    expect(service.setSection).toHaveBeenCalledWith(
      '/tmp/project',
      'agentConversations',
      value,
      null,
    )
  })

  it('validates messageOrder batches and omits snapshot from IPC reply', async () => {
    const service = createService()
    service.setSection.mockResolvedValue({
      sections: {
        agentConversations: {
          storage: 'split',
          conversations: { c1: { id: 'c1', messages: [] } },
          conversationOrder: ['c1'],
          activeConversationId: 'c1',
        },
      },
    })
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never)
    const setSection = mockIpcMain.handlers.get('workspaceState:setSection')!

    const validBatch = {
      schemaVersion: 2,
      conversations: {
        c1: {
          id: 'c1',
          messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          messageOrder: ['m1', 'm2'],
        },
      },
      conversationOrder: ['c1'],
      activeConversationId: 'c1',
    }
    const reply = await setSection(
      { sender: 'trusted' },
      '/tmp/project',
      'agentConversations',
      validBatch,
      null,
    )
    expect(reply).toEqual({ success: true })
    expect(reply).not.toHaveProperty('snapshot')

    await expect(
      setSection(
        { sender: 'trusted' },
        '/tmp/project',
        'agentConversations',
        {
          conversations: {
            c1: { id: 'c1', messages: [], messageOrder: [123] },
          },
        },
        null,
      ),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'workspace_flush_failed',
    })
  })

  it('writes a bounded known section for an absolute workspace', async () => {
    const service = createService()
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never)

    await expect(
      mockIpcMain.handlers.get('workspaceState:setSection')?.(
        { sender: 'trusted' },
        '/tmp/project',
        'layout',
        { sidebarWidth: 240 },
        null,
      ),
    ).resolves.toMatchObject({ success: true })
    expect(service.setSection).toHaveBeenCalledWith(
      '/tmp/project',
      'layout',
      { sidebarWidth: 240 },
      null,
    )
  })

  it('rejects renderer writes to the main-owned tabs section', async () => {
    const service = createService()
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never)

    await expect(
      mockIpcMain.handlers.get('workspaceState:setSection')?.(
        { sender: 'trusted' },
        '/tmp/project',
        'tabs',
        { tabs: [] },
        null,
      ),
    ).resolves.toEqual({
      success: false,
      error: '保存 tabs 失败：tabs 已由主进程 Workbench model 单独拥有，renderer 不得直接写入',
      errorCode: 'workspace_flush_failed',
    })
    expect(service.setSection).not.toHaveBeenCalled()
  })

  it('commits the main-process active workspace and persists only its canonical path', async () => {
    const service = createService()
    const settings = { set: vi.fn(async () => ({})), getAll: () => ({ defaultWorkspacePath: '' }) }
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never, settings as never)

    await expect(
      mockIpcMain.handlers.get('workspaceState:setActiveLocalWorkspace')?.(
        { sender: 'trusted' },
        '/private/tmp/project',
        'selection',
        activationRequest,
      ),
    ).resolves.toEqual({
      success: true,
      activeWorkspace: { workspacePath: '/private/tmp/project', generation: 2 },
    })
    expect(settings.set).toHaveBeenCalledWith({
      lastWorkspacePath: '/private/tmp/project',
      startupWorkspaceTarget: 'resume',
    })
  })

  it('rejects a renderer-invented workspace that has no picker or recent-project capability', async () => {
    const service = createService()
    const sender = { id: 17 }
    const fileService = {
      canActivateWorkspace: vi.fn(() => false),
      registerPickerSelection: vi.fn(),
    }
    registerWorkspaceStateIpc(
      service as never,
      createGuard(sender) as never,
      undefined,
      fileService as never,
    )

    await expect(
      mockIpcMain.handlers.get('workspaceState:resolveLocalWorkspace')?.(
        { sender },
        '/tmp/invented',
      ),
    ).resolves.toMatchObject({ valid: false })
    expect(service.resolveLocalWorkspace).not.toHaveBeenCalled()
  })

  it('does not let workspace-state reads or writes mint a capability for an arbitrary path', async () => {
    const service = createService()
    const sender = { id: 23 }
    const fileService = {
      canActivateWorkspace: vi.fn((_rendererId: number, path: string) => path === '/tmp/allowed'),
      registerPickerSelection: vi.fn(),
    }
    registerWorkspaceStateIpc(
      service as never,
      createGuard(sender) as never,
      undefined,
      fileService as never,
    )

    await expect(
      mockIpcMain.handlers.get('workspaceState:get')?.({ sender }, '/tmp/invented', null),
    ).rejects.toThrow('主进程已授权')
    await expect(
      mockIpcMain.handlers.get('workspaceState:setSection')?.(
        { sender },
        '/tmp/invented',
        'layout',
        {},
        null,
      ),
    ).resolves.toMatchObject({ success: false })
    await expect(
      mockIpcMain.handlers.get('workspaceState:clear')?.({ sender }, '/tmp/invented', null),
    ).resolves.toMatchObject({ success: false })
    expect(service.getSnapshot).not.toHaveBeenCalled()
    expect(service.setSection).not.toHaveBeenCalled()
    expect(service.clear).not.toHaveBeenCalled()

    await expect(
      mockIpcMain.handlers.get('workspaceState:setSection')?.(
        { sender },
        '/tmp/allowed',
        'layout',
        { sidebarWidth: 240 },
        null,
      ),
    ).resolves.toMatchObject({ success: true })
  })

  it('registers main-owned workspace history as renderer-lifetime project access', async () => {
    const service = createService()
    service.listLocalWorkspaces.mockReturnValue([
      {
        workspaceKey: '/tmp/project',
        workspacePath: '/tmp/project',
        ownerKey: 'local:owner-1',
        updatedAt: 1,
      },
    ])
    const sender = { id: 29, once: vi.fn() }
    const fileService = {
      registerKnownWorkspaces: vi.fn(),
      registerPickerSelection: vi.fn(),
      releaseRendererCapabilities: vi.fn(),
    }
    registerWorkspaceStateIpc(
      service as never,
      createGuard(sender) as never,
      undefined,
      fileService as never,
    )

    expect(
      mockIpcMain.handlers.get('workspaceState:listLocalWorkspaces')?.({ sender }, 'local:owner-1'),
    ).toEqual([expect.objectContaining({ workspacePath: '/tmp/project' })])
    expect(fileService.registerKnownWorkspaces).toHaveBeenCalledWith(29, ['/tmp/project'])
    expect(fileService.registerPickerSelection).not.toHaveBeenCalled()
    expect(sender.once).toHaveBeenCalledWith('destroyed', expect.any(Function))

    const cleanup = sender.once.mock.calls[0]?.[1] as (() => void) | undefined
    cleanup?.()
    expect(fileService.releaseRendererCapabilities).toHaveBeenCalledWith(29)
  })
})

function createService() {
  return {
    getFixedSpaces: vi.fn(() => ({
      version: 1,
      personal: { workspacePath: '/default', projectId: 'personal' },
      company: null,
      legacyDefaultPath: '',
    })),
    ensurePersonalSpace: vi.fn(async () => ({
      version: 1,
      personal: { workspacePath: '/default', projectId: 'personal' },
      company: null,
      legacyDefaultPath: '',
    })),
    setPersonalSpace: vi.fn(async () => ({})),
    getDefaultWorkspacePath: vi.fn(() => '/default'),
    ensureDefaultWorkspace: vi.fn(async () => '/default'),
    getSnapshot: vi.fn(async () => ({ sections: {} })),
    setSection: vi.fn(async () => ({ sections: {} })),
    clear: vi.fn(async () => undefined),
    resolveLocalWorkspace: vi.fn(async () => ({ valid: true })),
    assertActivation: vi.fn(),
    getActiveLocalWorkspace: vi.fn(() => ({
      workspacePath: '/private/tmp/project',
      generation: 2,
    })),
    setActiveLocalWorkspace: vi.fn(async () => ({
      workspacePath: '/private/tmp/project',
      generation: 2,
    })),
    listLocalWorkspaces: vi.fn(
      (): Array<{
        workspaceKey: string
        workspacePath: string
        ownerKey: string | null
        updatedAt: number
      }> => [],
    ),
    getDiagnostics: vi.fn(() => ({})),
  }
}

const activationRequest = {
  requestId: crypto.randomUUID(),
  expected: { ref: { kind: 'global' }, generation: 1 },
}

function createGuard(trustedSender: unknown) {
  return {
    assert: (event: { sender: unknown }) => {
      if (event.sender !== trustedSender) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: unknown }) => event.sender === trustedSender,
  }
}

it.each(['cancel', 'timeout'])(
  'handles %s before path resolution and releases the renderer slot',
  async (reason) => {
    const sender = Object.assign(new (await import('node:events')).EventEmitter(), { id: 42 })
    const agent = vi.fn(async () => JSON.stringify({ version: 1, summary: '', facts: [] }))
    registerWorkspaceStateIpc(
      createService() as never,
      createGuard(sender) as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agent,
    )
    const generate = mockIpcMain.handlers.get('workspaceState:generateBrief')!
    const cancel = mockIpcMain.handlers.get('workspaceState:cancelBrief')!
    const id = '11111111-1111-4111-8111-111111111111'
    vi.useFakeTimers()
    try {
      const pending = generate({ sender }, process.cwd(), id)
      if (reason === 'cancel') await cancel({ sender }, id)
      else vi.advanceTimersByTime(30_000)
      await expect(pending).rejects.toThrow(reason === 'timeout' ? '提炼超时' : undefined)
    } finally {
      vi.useRealTimers()
    }
    expect(agent).not.toHaveBeenCalled()
    await generate({ sender }, process.cwd(), id)
    expect(agent).toHaveBeenCalledOnce()
    expect(sender.listenerCount('destroyed')).toBe(0)
  },
)

it('keeps interrupted conversation chunks out of storage and isolates sender, workspace, owner and transfer', async () => {
  const { EventEmitter } = await import('node:events')
  const { CONVERSATION_CHUNK_BYTES: size } = await import('../../shared/ipc/workspace-state')
  const sender = Object.assign(new EventEmitter(), { id: 30 })
  const other = Object.assign(new EventEmitter(), { id: 31 })
  const service = createService()
  const canActivateWorkspace = vi.fn(() => true)
  const guard = {
    assert(e: { sender: unknown }) {
      if (e.sender !== sender && e.sender !== other) throw Error('untrusted')
    },
  }
  registerWorkspaceStateIpc(service as never, guard as never, undefined, {
    canActivateWorkspace,
  } as never)
  const handle = mockIpcMain.handlers.get('workspaceState:saveConversationChunk')!
  const part = {
    transferId: crypto.randomUUID(),
    offset: 0,
    totalBytes: 9 * size,
    data: new Uint8Array(size),
  }
  const send = (offset: number, props = {}, workspace = '/w', owner = 'owner', source = sender) =>
    handle({ sender: source }, workspace, owner, { ...part, offset, ...props })
  const failed = { success: false, errorCode: 'workspace_flush_failed' }
  expect(() => send(0, {}, '/w', 'owner', {} as typeof sender)).toThrow('untrusted')
  expect(await send(0, { totalBytes: Number.MAX_SAFE_INTEGER + 1 })).toMatchObject(failed)
  expect(await send(0, { data: new Uint8Array(1) })).toMatchObject(failed)
  expect(await send(0)).toEqual({ receivedBytes: size })
  expect(await send(0)).toMatchObject(failed)
  expect(await send(size, {}, '/w', 'owner', other)).toMatchObject(failed)
  expect(await send(size, {}, '/w', 'other')).toMatchObject(failed)
  expect(await send(size, {}, '/other')).toMatchObject(failed)
  expect(await send(size, { transferId: crypto.randomUUID() })).toMatchObject(failed)
  expect(await send(2 * size)).toMatchObject(failed)
  canActivateWorkspace.mockReturnValueOnce(false)
  expect(await send(size)).toMatchObject(failed)
  expect(await send(size)).toEqual({ receivedBytes: 2 * size })
  expect(await send(size)).toMatchObject(failed)
  sender.emit('destroyed')
  expect(await send(2 * size)).toMatchObject(failed)
  expect(sender.listenerCount('render-process-gone')).toBe(0)
  vi.useFakeTimers()
  try {
    expect(await send(0)).toEqual({ receivedBytes: size })
    vi.advanceTimersByTime(31_000)
    expect(await send(size)).toMatchObject(failed)
  } finally {
    vi.useRealTimers()
  }
  expect(sender.listenerCount('destroyed')).toBe(0)
  expect(service.setSection).not.toHaveBeenCalled()
})

it('validates assembled message shape, order, depth and count before storage', async () => {
  const { parseAssembledConversation: parse } = await import('../../shared/ipc/workbench-contract')
  const message = { id: 'msg', content: [{ type: 'text', text: '好' }] }
  const batch = (messages: unknown[], order: unknown[] = ['msg']) => ({
    conversations: { c: { id: 'c', messages, messageOrder: order } },
  })
  expect(parse(batch([message]))).toEqual(batch([message]))
  expect(parse(batch([message, message]))).toEqual(batch([message, message]))
  expect(() => parse(batch([message, {}]))).toThrow()
  expect(() => parse(batch([message], [1]))).toThrow()
  const large = batch([{ ...message, content: Array(100001).fill(null) }])
  const { workspaceStateConversationValueSchema } =
    await import('../../shared/ipc/workbench-contract')
  expect(() => workspaceStateConversationValueSchema.parse(large)).toThrow('结构过于复杂')
  expect(parse(large)).toBe(large)
  expect(() => parse(batch([{ ...message, content: Array(1000001).fill(null) }]))).toThrow(
    '结构过于复杂',
  )
  let deep: unknown[] = []
  for (let i = 0; i < 70; i++) deep = [deep]
  expect(() => parse(batch([{ ...message, content: deep }]))).toThrow()
})

it('persists exactly once after a complete retry, forwarding only the final commit result', async () => {
  const { EventEmitter } = await import('node:events')
  const { CONVERSATION_CHUNK_BYTES: size } = await import('../../shared/ipc/workspace-state')
  const sender = Object.assign(new EventEmitter(), { id: 32 })
  const { mkdtemp, rm, readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { writeConversationBody, conversationFilePath } = await import('./conversation-body-store')
  const temp = await mkdtemp(join(tmpdir(), 'cclink-chunk-retry-'))
  try {
    const service = {
      ...createService(),
      setSection: vi.fn(
        async (
          _workspace: string,
          _section: string,
          batch: { conversations: { c: Record<string, unknown> } },
          _owner: string,
        ) => {
          await writeConversationBody(temp, 'c', null, batch.conversations.c)
        },
      ),
    }
    registerWorkspaceStateIpc(service as never, createGuard(sender) as never)
    const handle = mockIpcMain.handlers.get('workspaceState:saveConversationChunk')!
    const text = 'x'.repeat(size * 8) + '尾部🙂'
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        conversations: {
          c: {
            id: 'c',
            messages: [{ id: 'm', role: 'assistant', content: [{ type: 'text', text }] }],
            messageOrder: ['m'],
          },
        },
        conversationOrder: ['c'],
        activeConversationId: 'c',
        schemaVersion: 2,
      }),
    )
    const send = (transferId: string, offset: number) =>
      handle({ sender }, '/workspace', 'owner', {
        transferId,
        offset,
        totalBytes: bytes.length,
        data: bytes.slice(offset, offset + size),
      })
    const oldId = crypto.randomUUID()
    const id = crypto.randomUUID()
    expect(await send(oldId, 0)).toEqual({ receivedBytes: size })
    expect(await send(id, 0)).toEqual({ receivedBytes: size })
    expect(await send(oldId, size)).toMatchObject({ success: false })
    for (let offset = size; offset < bytes.length; offset += size) {
      expect(service.setSection).not.toHaveBeenCalled()
      const reply = await send(id, offset)
      if (offset + size < bytes.length) expect(reply).toEqual({ receivedBytes: offset + size })
      else expect(reply).toEqual({ success: true })
    }
    expect(service.setSection).toHaveBeenCalledOnce()
    const [path, section, , owner] = service.setSection.mock.calls[0]!
    expect([path, section, owner]).toEqual(['/workspace', 'agentConversations', 'owner'])
    // A normal v1 reader must see the original text, never a marker or temp file.
    const stored = JSON.parse(await readFile(conversationFilePath(temp, 'c'), 'utf8'))
    expect(stored.conversation.messages[0].content[0].text === text).toBe(true)
    expect(sender.listenerCount('destroyed')).toBe(0)
    expect(await send(id, size * 8)).toMatchObject({ success: false })
    expect(service.setSection).toHaveBeenCalledOnce()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}, 20000)

it('publishes a single committed deletion through both ordinary IPC and the final chunk', async () => {
  const { EventEmitter } = await import('node:events')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { mkdtemp, rm, stat } = await import('node:fs/promises')
  const { CONVERSATION_CHUNK_BYTES: size } = await import('../../shared/ipc/workspace-state')
  const { WorkspaceStateService } = await import('./workspace-state-service')
  const dir = await mkdtemp(join(tmpdir(), 'studio-delete-chunks-'))
  mockPath.mockReturnValue(dir)
  const service = new WorkspaceStateService()
  try {
    const sender = Object.assign(new EventEmitter(), { id: 40 })
    await service.loadState()
    const listener = vi.fn()
    service.onConversationDeleted(listener)
    registerWorkspaceStateIpc(service, createGuard(sender) as never)
    const set = mockIpcMain.handlers.get('workspaceState:setSection')!
    const send = mockIpcMain.handlers.get('workspaceState:saveConversationChunk')!
    const owner = 'local:owner'
    const mutation = (conversationId: string) => ({
      conversationHistoryMutation: { type: 'delete-conversation', conversationId },
    })
    const initial = {
      conversations: { a: { id: 'a', messages: [] }, b: { id: 'b', messages: [] } },
      conversationOrder: ['a', 'b'],
    }
    expect(await set({ sender }, null, 'agentConversations', initial, owner)).toMatchObject({
      success: true,
    })
    expect(
      await set(
        { sender },
        null,
        'agentConversations',
        { conversations: {}, conversationOrder: ['b'] },
        owner,
        mutation('a'),
      ),
    ).toMatchObject({ success: true })
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: null,
      ownerKey: owner,
      conversationId: 'a',
    })
    listener.mockClear()
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        conversations: {
          c: {
            id: 'c',
            messages: [
              {
                id: 'm',
                role: 'assistant',
                content: [{ type: 'text', text: 'x'.repeat(8 * size) }],
              },
            ],
          },
        },
        conversationOrder: ['c'],
        activeConversationId: 'c',
      }),
    )
    const transferId = crypto.randomUUID()
    for (let offset = 0; offset < bytes.length; offset += size) {
      const last = offset + size >= bytes.length
      expect(listener).not.toHaveBeenCalled()
      const reply = await send(
        { sender },
        null,
        owner,
        { transferId, offset, totalBytes: bytes.length, data: bytes.slice(offset, offset + size) },
        last ? mutation('b') : undefined,
      )
      if (last) expect(reply).toMatchObject({ success: true })
      else expect(reply).toEqual({ receivedBytes: offset + size })
    }
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: null,
      ownerKey: owner,
      conversationId: 'b',
    })
  } finally {
    try {
      // flush() intentionally does not wait for the secondary Documents copy.
      await vi.waitFor(() => expect(service['recoveryDiagnostics']['documentWriting']).toBe(false))
    } finally {
      mockPath.mockReset()
      await rm(dir, { recursive: true, force: true })
    }
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it('stages split deltas, aborts without touching either file and commits once after checking omitted IDs', async () => {
  const { EventEmitter } = await import('node:events')
  const { mkdtemp, rm, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { WorkspaceStateService } = await import('./workspace-state-service')
  const bodies = await import('./conversation-body-store')
  const dir = await mkdtemp(join(tmpdir(), 'studio-split-'))
  mockPath.mockReturnValue(dir)
  const service = new WorkspaceStateService()
  const writes = vi.spyOn(bodies, 'writeConversationBody')
  const owner = 'local:test'
  const message = (id: string, text: string) => ({
    id,
    role: 'assistant',
    content: [{ type: 'text', text }],
  })
  const snapshot = (messages: unknown[], order?: string[]) => ({
    conversations: {
      c: {
        id: 'c',
        updatedAt: 2,
        messages,
        ...(order ? { messageDelta: true, messageOrder: order } : {}),
      },
    },
    conversationOrder: ['c'],
    activeConversationId: 'c',
  })
  try {
    await service.loadState()
    const sender = Object.assign(new EventEmitter(), { id: 51 })
    registerWorkspaceStateIpc(service, createGuard(sender) as never)
    const send = mockIpcMain.handlers.get('workspaceState:saveConversationChunk')!
    const set = mockIpcMain.handlers.get('workspaceState:setSection')!
    await service.setSection(
      null,
      'agentConversations',
      snapshot([message('old', 'previous')]),
      owner,
    )
    await service.setSection(
      null,
      'agentConversations',
      snapshot([message('old', 'confirmed')]),
      owner,
    )
    const path = bodies.conversationFilePath(writes.mock.calls.at(-1)![0], 'c')
    const original = await readFile(path, 'utf8')
    const backup = await readFile(path + '.bak', 'utf8')
    writes.mockClear()
    const { CONVERSATION_CHUNK_BYTES: size } = await import('../../shared/ipc/workspace-state')
    const upload = (value: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(value))
      const transferId = crypto.randomUUID()
      return (offset: number) =>
        send({ sender }, null, owner, {
          transferId,
          offset,
          totalBytes: bytes.length,
          data: bytes.slice(offset, offset + size),
        })
    }
    const changes = [message('b', 'x'.repeat(size)), message('a', 'new')]
    const value = snapshot(changes, ['old', 'a', 'b'])
    const interrupted = upload(value)
    expect(await interrupted(0)).toEqual({ receivedBytes: size })
    sender.emit('render-process-gone')
    expect(await interrupted(size)).toMatchObject({ success: false })
    const bad = upload(snapshot(changes, ['missing', 'old', 'a', 'b']))
    await bad(0)
    expect(await bad(size)).toMatchObject({ success: false, retryFullConversationSnapshot: true })
    expect(writes).not.toHaveBeenCalled()
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(await readFile(path + '.bak', 'utf8')).toBe(backup)
    const complete = upload(value)
    await complete(0)
    expect(writes).not.toHaveBeenCalled()
    expect(await complete(size)).toMatchObject({
      success: true,
      conversationVersions: [['c', expect.any(String), 2]],
    })
    expect(writes).toHaveBeenCalledOnce()
    expect(await readFile(path + '.bak', 'utf8')).toBe(original)
    const stored = JSON.parse(await readFile(path, 'utf8')).conversation
    expect(stored.messages.map((m: { id: string }) => m.id)).toEqual(['old', 'a', 'b'])
    expect(stored.messages[0].content[0].text).toBe('confirmed')
    const many = snapshot(
      [{ id: 'many', content: Array(34000).fill({ type: 'text', text: 'x' }) }],
      ['old', 'a', 'b', 'many'],
    )
    expect(await set({ sender }, null, 'agentConversations', many, owner)).toMatchObject({
      success: false,
      rejectionReason: 'structure',
    })
    expect(await upload(many)(0)).toMatchObject({ success: true })
    const after = JSON.parse(await readFile(path, 'utf8')).conversation
    expect(after.messages.at(-1).content).toHaveLength(34000)
    expect(sender.listenerCount('destroyed')).toBe(0)
  } finally {
    writes.mockRestore()
    await service.flush()
    // Production flush deliberately excludes the background Documents copy.
    // Here both destinations live in dir. Wait for its final coalesced write too.
    await vi.waitFor(() => expect(service['recoveryDiagnostics']['documentWriting']).toBe(false))
    await rm(dir, { recursive: true, force: true })
  }
}, 20000)

it.each(['original', 'different turn'])(
  'cancels the %s on workspace switch before the remote start reply without renderer IPC',
  async (scenario) => {
    const { EventEmitter } = await import('node:events')
    const { RemoteProjectFiles } = await import('../fs/remote-project-files')
    const { draftRemoteHome } = await import('./remote-home-draft')
    const sender = Object.assign(new EventEmitter(), { id: 51 })
    const ref = {
      kind: 'remote' as const,
      transport: 'codexhost' as const,
      endpointId: 'host',
      path: '/project',
      workspaceId: '/project',
    }
    let generation = 1
    let changed!: () => void
    let finish!: () => void
    let taskSignal!: AbortSignal
    let cleanup!: Promise<string>
    const service = {
      ...createService(),
      getActivation: () => ({ ref, generation }),
      onActiveWorkspaceChanged: (listener: () => void) => {
        changed = listener
      },
    }
    const sessions = {
      startReview: vi.fn(
        () =>
          new Promise<{ sessionId: string; turnId: string }>((resolve) => {
            finish = () => resolve({ sessionId: 'session', turnId: 'original' })
          }),
      ),
      readSession: vi.fn(async () => ({
        session: {
          id: 'session',
          machineId: 'host',
          workspacePath: '/isolated',
          harness: 'codex' as const,
          title: 'draft',
          createdAt: 1,
          updatedAt: 1,
        },
        activeTurnId: scenario,
        epoch: 'epoch',
        link: 'online' as const,
        turns: [],
        interactions: [],
      })),
      interrupt: vi.fn(async () => {}),
    }
    const entry = { id: 'root', name: 'project', path: ref.path, modifiedByAgent: false }
    registerWorkspaceStateIpc(
      service as never,
      createGuard(sender) as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      vi.fn(),
      undefined,
      undefined,
      (target, signal, generate) => {
        taskSignal = signal
        const initial = generation
        const source = new RemoteProjectFiles(
          target,
          {
            listFileTree: async () => ({
              success: true,
              tree: {
                ...entry,
                type: 'directory',
                children: [
                  { ...entry, id: 'child', name: 'src', path: '/project/src', type: 'directory' },
                ],
              },
            }),
            readFile: vi.fn(),
            getStatus: vi.fn(),
          },
          () => undefined,
          () => {
            if (initial !== generation) throw Error('项目已切换')
          },
        )
        return (cleanup = draftRemoteHome(target, signal, source, sessions, generate))
      },
    )
    const start = mockIpcMain.handlers.get('workspaceState:draftRemoteHome')!
    const pending = start({ sender }, ref, crypto.randomUUID()).catch((error: Error) => error)
    await vi.waitFor(() => expect(finish).toBeDefined())
    generation++
    changed()
    const cancelledBeforeReply = taskSignal.aborted
    finish()
    await expect(cleanup).rejects.toThrow()
    expect(await pending).toBeInstanceOf(Error)
    expect(cancelledBeforeReply).toBe(true)
    expect(sender.listenerCount('destroyed')).toBe(0)
    expect(sessions.readSession).toHaveBeenCalledExactlyOnceWith('session', false)
    if (scenario === 'original') {
      expect(sessions.interrupt).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'session',
        turnId: 'original',
        epoch: 'epoch',
        ref: { ...ref, workspaceId: '/isolated', path: '/isolated' },
      })
    } else expect(sessions.interrupt).not.toHaveBeenCalled()
  },
)

it('keeps a replacement draft alive through late cancellation and completion of its predecessor', async () => {
  const { EventEmitter } = await import('node:events')
  const sender = Object.assign(new EventEmitter(), { id: 52 })
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'host',
    path: '/project',
    workspaceId: '/project',
  }
  let changed!: () => void
  const service = {
    ...createService(),
    onActiveWorkspaceChanged: (listener: () => void) => {
      changed = listener
    },
  }
  const tasks: { signal: AbortSignal; finish: (text: string) => void }[] = []
  registerWorkspaceStateIpc(
    service as never,
    createGuard(sender) as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    vi.fn(),
    undefined,
    undefined,
    (_, signal) =>
      new Promise((finish) => {
        tasks.push({ signal, finish })
      }),
  )
  const start = mockIpcMain.handlers.get('workspaceState:draftRemoteHome')!
  const cancel = mockIpcMain.handlers.get('workspaceState:cancelBrief')!
  const id = crypto.randomUUID()
  const first = start({ sender }, ref, id).catch((error: Error) => error)
  tasks[0].finish('old')
  changed()
  expect(await first).toBeInstanceOf(Error)
  const second = start({ sender }, ref, crypto.randomUUID())
  await cancel({ sender }, id)
  expect(tasks[1].signal.aborted).toBe(false)
  tasks[1].finish('new')
  expect(await second).toBe('new')
  expect(sender.listenerCount('destroyed')).toBe(0)
})
