import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
}))

vi.mock('electron', () => ({ ipcMain: mockIpcMain }))

import { registerWorkspaceStateIpc } from './workspace-state-ipc'

describe('registerWorkspaceStateIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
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

  it('does not overwrite remembered intent when startup falls back to global', async () => {
    const service = createService()
    const settings = { set: vi.fn(), getAll: () => ({ defaultWorkspacePath: '' }) }
    registerWorkspaceStateIpc(service as never, createGuard('trusted') as never, settings as never)
    await mockIpcMain.handlers.get('workspaceState:setActiveLocalWorkspace')!(
      { sender: 'trusted' },
      null,
      'restore',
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
        '/tmp/project',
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
