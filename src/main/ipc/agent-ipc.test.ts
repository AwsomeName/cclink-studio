import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRoleSummary } from '../../shared/agent-role'
import type { AgentSkillSummary } from '../../shared/agent-skill'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
}))

vi.mock('electron', () => ({ ipcMain: mockIpcMain }))

import { registerAgentIpc } from './agent-ipc'

describe('registerAgentIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
  })

  it('rejects an untrusted sender before reaching the Agent bridge', () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    expect(() =>
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'other' }, 'hello'),
    ).toThrow('untrusted')
    expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
  })

  it('restricts manual suggestions to the trusted sender and its active bound project', async () => {
    const deps = createDeps()
    const request = vi.fn(async () => ({ status: 'empty' }))
    const cancel = vi.fn()
    Object.assign(deps.agentBridge, {
      requestPromptSuggestion: request,
      cancelPromptSuggestion: cancel,
    })
    registerAgentIpc(deps as never)
    const invoke = mockIpcMain.handlers.get('agent:requestPromptSuggestion')!
    const stop = mockIpcMain.handlers.get('agent:cancelPromptSuggestion')!
    const sender = { sender: 'trusted' }
    const input = {
      workspaceKey: '/tmp/project',
      conversationId: 'agent-default',
      requestId: crypto.randomUUID(),
      runId: 'r',
      recentTurns: [{ role: 'assistant', text: '完成' }],
    }
    expect(() => invoke({ sender: 'foreign' }, input)).toThrow('untrusted')
    expect(() => stop({ sender: 'foreign' }, input.requestId)).toThrow('untrusted')
    expect(() => invoke(sender, { ...input, runtime: 'codex' })).toThrow()
    expect(() => stop(sender, 'bad')).toThrow()
    expect(await invoke(sender, input)).toEqual({ status: 'unavailable' })
    await mockIpcMain.handlers.get('agent:sendMessage')!(sender, input.conversationId, {
      message: 'hello',
      workspaceRef: { kind: 'local', path: input.workspaceKey },
    })
    expect(await invoke(sender, input)).toEqual({ status: 'empty' })
    stop(sender, input.requestId)
    expect(cancel).toHaveBeenCalledOnce()
    deps.setCurrentWorkspacePath('/elsewhere')
    expect(await invoke(sender, input)).toEqual({ status: 'unavailable' })
    expect(request).toHaveBeenCalledOnce()
  })

  it('refuses a reset if the runtime started before its IPC arrived', () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)
    deps.agentBridge.isBusy.mockReturnValue(true)
    const reset = () =>
      mockIpcMain.handlers.get('agent:resetSession')?.({ sender: 'trusted' }, 'chat')
    expect(reset).toThrow('请先结束本轮任务')
    expect(deps.agentBridge.resetSession).not.toHaveBeenCalled()
    deps.agentBridge.isBusy.mockReturnValue(false)
    reset()
    expect(deps.agentBridge.resetSession).toHaveBeenCalledWith('chat')
  })

  it('rejects oversized messages before reaching the Agent bridge', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    await expect(
      mockIpcMain.handlers.get('agent:sendMessage')?.(
        { sender: 'trusted' },
        'x'.repeat(1024 * 1024 + 1),
      ),
    ).rejects.toThrow()
    expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
  })

  it('validates and forwards bounded supplements to the exact conversation and Run', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)
    const input = {
      runId: 'run-1',
      messageId: '0b43e1d8-f538-4919-9509-f201bf6c42bc',
      content: '  correction  ',
    }
    const invoke = (...args: unknown[]) => mockIpcMain.handlers.get('agent:supplement')?.(...args)
    await expect(invoke({ sender: 'trusted' }, 'conversation-1', input)).resolves.toEqual({
      status: 'received',
    })
    expect(deps.agentBridge.supplement).toHaveBeenCalledWith('conversation-1', {
      ...input,
      content: 'correction',
    })
    for (const invalid of [
      { ...input, content: ' ' },
      { ...input, content: 'x'.repeat(8193) },
      { ...input, runId: '' },
      { ...input, messageId: 'bad' },
      { ...input, attachments: [] },
    ]) {
      expect(() => invoke({ sender: 'trusted' }, 'conversation-1', invalid)).toThrow()
    }
    expect(() => invoke({ sender: 'other' }, 'conversation-1', input)).toThrow('untrusted')
    expect(deps.agentBridge.supplement).toHaveBeenCalledTimes(1)
  })

  it('forwards exact cancellation and run-status queries with both identifiers', async () => {
    const deps = createDeps()
    const run = {
      conversationId: 'conversation-1',
      runId: 'run-1',
      status: 'cancelling' as const,
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: null,
    }
    deps.agentBridge.abort.mockResolvedValue({ accepted: true, run })
    deps.agentBridge.getRunStatus.mockReturnValue(run)
    registerAgentIpc(deps as never)

    await expect(
      mockIpcMain.handlers.get('agent:abort')?.({ sender: 'trusted' }, 'conversation-1', 'run-1'),
    ).resolves.toEqual({ accepted: true, run })
    expect(deps.agentBridge.abort).toHaveBeenCalledWith('conversation-1', 'run-1')
    expect(
      mockIpcMain.handlers.get('agent:getRunStatus')?.(
        { sender: 'trusted' },
        'conversation-1',
        'run-1',
      ),
    ).toEqual(run)
  })

  it('queries the persisted run ledger while the Agent backend is unavailable', () => {
    const deps = createDeps()
    const run = {
      conversationId: 'conversation-1',
      runId: 'run-before-restart',
      status: 'failed' as const,
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: 2,
      errorCode: 'runtime_owner_lost',
    }
    const getRun = vi.fn(() => run)
    registerAgentIpc({
      ...deps,
      getAgentBridge: () => null,
      getAgentRuntimeStateStore: () => ({ getRun }),
    } as never)

    expect(
      mockIpcMain.handlers.get('agent:getRunStatus')?.(
        { sender: 'trusted' },
        'conversation-1',
        'run-before-restart',
      ),
    ).toEqual(run)
    expect(getRun).toHaveBeenCalledWith('conversation-1', 'run-before-restart')
  })

  it('normalizes a valid bounded message before forwarding it', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    await expect(
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
        message: '  hello  ',
        workspaceRef: { kind: 'local', path: '/tmp/project' },
      }),
    ).resolves.toEqual({ success: true })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledWith(
      'hello',
      'conversation-1',
      expect.objectContaining({
        interactiveLocalMessage: true,
        workspaceRef: { kind: 'local', path: '/tmp/project' },
      }),
    )
  })

  it('takes the full-machine grant from the main process only', async () => {
    const deps = createDeps()
    const grant = { protectedRoots: ['/data'] }
    const issueMachineAccess = vi.fn().mockResolvedValueOnce(grant).mockResolvedValue(undefined)
    registerAgentIpc({ ...deps, issueMachineAccess } as never)
    const workspaceRef = { kind: 'local', path: '/tmp/project' }
    const send = async (extra: object) =>
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'chat', {
        message: 'hi',
        workspaceRef,
        ...extra,
      })
    const sent = () =>
      (deps.agentBridge.sendMessage.mock.calls as unknown[][]).map((call) => call[2])
    await send({})
    expect(issueMachineAccess).toHaveBeenCalledWith('chat', workspaceRef)
    expect(sent()[0]).toMatchObject({ machineAccess: grant })
    await send({ machineAccess: { protectedRoots: [] } }).catch(() => undefined)
    expect(sent().slice(1)).not.toContainEqual(
      expect.objectContaining({ machineAccess: expect.anything() }),
    )
  })

  it('resolves affair ids on each send and rejects stale references before starting a run', async () => {
    const deps = createDeps()
    const id = '3f2b6c1e-8a4d-4c2e-9b1a-0d5e7f6a8b9c'
    const summary = {
      title: '新标题',
      status: '待你决定',
      ownerId: 'bot',
      ownerName: '研究员',
      homeLabel: '我的空间',
    }
    const resolveAffairReference = vi
      .fn()
      .mockResolvedValueOnce(summary)
      .mockRejectedValueOnce(Error('交办已改派'))
    registerAgentIpc({ ...deps, resolveAffairReference } as never)
    const input = {
      message: '讨论',
      workspaceRef: { kind: 'local', path: '/tmp/project' },
      resources: [
        {
          id: 'old',
          kind: 'owner-affair',
          label: '过期标题',
          detail: '过期摘要',
          ref: { type: 'owner-affair', affairId: id },
        },
      ],
    }
    const send = () =>
      mockIpcMain.handlers.get('agent:sendMessage')!({ sender: 'trusted' }, 'chat', input)
    await expect(send()).resolves.toMatchObject({ success: true })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledWith(
      '讨论',
      'chat',
      expect.objectContaining({
        resources: [
          {
            id: 'owner-affair:' + id,
            label: '交办：新标题',
            kind: 'owner-affair',
            ref: { type: 'owner-affair', affairId: id, affair: summary },
          },
        ],
      }),
    )
    expect(resolveAffairReference).toHaveBeenCalledWith(id, 'chat', {
      kind: 'local',
      path: '/tmp/project',
    })
    await expect(send()).resolves.toEqual({
      success: false,
      invalidAffairIds: [id],
      error: '交办已改派',
    })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('rejects mismatched Bot desk bindings before calling the backend', async () => {
    const deps = createDeps()
    registerAgentIpc({ ...deps, ownerDeskPath: async () => '/tmp/biology' } as never)
    const send = (workspaceRef?: unknown) =>
      mockIpcMain.handlers.get('agent:sendMessage')!(
        { sender: 'trusted' },
        'owner-desk-3f2b6c1e-8a4d-4c2e-9b1a-0d5e7f6a8b9c',
        { message: 'pwd', workspaceRef },
      )
    for (const ref of [undefined, { kind: 'global' }, { kind: 'local', path: '/tmp/project' }]) {
      expect(await send(ref)).toMatchObject({
        success: false,
        error: expect.stringContaining('/tmp/biology'),
      })
    }
    expect((await send({ kind: 'local', path: '/tmp/biology' })).success).toBe(false)
    expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
    deps.setCurrentWorkspacePath('/tmp/biology')
    expect((await send({ kind: 'local', path: '/tmp/biology' })).success).toBe(true)
  })

  it('binds text-only sends to the backend tool restrictions and rejects an unsupported runtime', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)
    const send = mockIpcMain.handlers.get('agent:sendMessage')!
    const input = { message: '核对', toolAccess: 'none', workspaceRef: { kind: 'global' } }
    await send({ sender: 'trusted' }, 'conversation-1', {
      ...input,
      runtimeBinding: { kind: 'codex' },
    })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledWith(
      '核对',
      'conversation-1',
      expect.objectContaining({ allowedTools: [], disableBuiltinTools: true }),
    )
    await expect(
      send({ sender: 'trusted' }, 'conversation-1', {
        ...input,
        runtimeBinding: { kind: 'acp', implementationId: 'codex-acp' },
      }),
    ).resolves.toMatchObject({ success: false })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('accepts native images only for tool-free reading in the verified hub, never other text turns', async () => {
    const deps = createDeps()
    const issueMachineAccess = vi.fn()
    let hub = '/tmp/project'
    registerAgentIpc({ ...deps, issueMachineAccess, getHubWorkspacePath: () => hub } as never)
    const input = {
      message: '分析截图',
      inputMode: 'project-reading',
      toolAccess: 'none',
      workspaceRef: { kind: 'local', path: hub },
      runtimeBinding: { kind: 'codex' },
      images: [{ id: 'image-1', name: 'image.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
    }
    const send = (patch: object) =>
      mockIpcMain.handlers.get('agent:sendMessage')!({ sender: 'trusted' }, 'hub-session', {
        ...input,
        ...patch,
      })
    for (const kind of ['codex', 'claude-code', 'claude-local']) {
      await expect(send({ runtimeBinding: { kind } })).resolves.toMatchObject({ success: true })
      expect(deps.agentBridge.sendMessage).toHaveBeenLastCalledWith(
        input.message,
        'hub-session',
        expect.objectContaining({
          images: input.images,
          allowedTools: [],
          disableBuiltinTools: true,
        }),
      )
    }
    for (const patch of [
      { inputMode: undefined },
      { toolAccess: undefined },
      { workspaceRef: { kind: 'global' } },
      { runtimeBinding: { kind: 'acp', implementationId: 'agy' } },
      { runtimeBinding: { kind: 'acp', implementationId: 'opencode' } },
      { skills: [{ skillId: 'example', version: 1 }] },
    ])
      await expect(send(patch)).resolves.toMatchObject({ success: false })
    hub = '/tmp/different'
    await expect(send({})).resolves.toMatchObject({ success: false })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledTimes(3)
    expect(issueMachineAccess).not.toHaveBeenCalled()
  })

  it('checks the Hub workspace before handing off and permits manual local changes', async () => {
    const deps = createDeps()
    const handoff = vi.fn().mockResolvedValue({ target: 'claude-local', skipped: [] })
    registerAgentIpc({
      ...deps,
      getHubWorkspacePath: () => '/tmp/project',
      getAgentBridge: () => ({ ...deps.agentBridge, handoff }),
    } as never)
    const switchTo = (targets: string[], quotaRunId?: string) =>
      mockIpcMain.handlers.get('agent:handoff')!({ sender: 'trusted' }, 'agent-default', {
        from: 'codex',
        targets,
        quotaRunId,
        workspaceRef: { kind: 'local', path: '/tmp/project' },
      })
    expect(() => switchTo(['codexhost'])).toThrow('Invalid option')
    await expect(switchTo(['opencode'])).rejects.toThrow('项目管理')
    await expect(switchTo(['claude-local'], 'run-1')).rejects.toThrow('项目管理')
    await expect(switchTo(['claude-local'])).resolves.toMatchObject({ target: 'claude-local' })
    expect(handoff).toHaveBeenCalledOnce()
  })

  it('rejects a renderer workspace that is not the main-process current workspace', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    await expect(
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
        message: '列出定时任务',
        workspaceRef: { kind: 'local', path: '/tmp/other-project' },
      }),
    ).resolves.toEqual({
      success: false,
      error: 'Agent 请求的工作空间与主进程当前工作空间不一致',
    })
    expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
  })

  it('does not let a conversation change its main-process workspace binding', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    await mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
      message: '第一次查询',
      workspaceRef: { kind: 'local', path: '/tmp/project' },
    })
    deps.setCurrentWorkspacePath('/tmp/other-project')
    await expect(
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
        message: '尝试切换项目',
        workspaceRef: { kind: 'local', path: '/tmp/other-project' },
      }),
    ).resolves.toEqual({
      success: false,
      error: '当前 Agent 会话已绑定其他本地工作空间',
    })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('rejects a local first bind that loses an atomic race to a global bind', async () => {
    const deps = createDeps()
    let releaseResolution!: () => void
    const resolutionGate = new Promise<void>((resolve) => {
      releaseResolution = resolve
    })
    deps.resolveLocalWorkspace.mockImplementation(async (workspacePath: string) => {
      if (workspacePath === '/tmp/project') await resolutionGate
      return { valid: true, workspacePath }
    })
    registerAgentIpc(deps as never)
    const send = mockIpcMain.handlers.get('agent:sendMessage')!

    const localBind = send({ sender: 'trusted' }, 'conversation-race', {
      message: '本地查询',
      workspaceRef: { kind: 'local', path: '/tmp/project' },
    })
    await vi.waitFor(() => expect(deps.resolveLocalWorkspace).toHaveBeenCalledTimes(2))
    await expect(
      send({ sender: 'trusted' }, 'conversation-race', {
        message: '全局查询',
        workspaceRef: { kind: 'global' },
      }),
    ).resolves.toEqual({ success: true })

    releaseResolution()
    await expect(localBind).resolves.toEqual({
      success: false,
      error: '当前 Agent 会话已绑定全局上下文，不能切换为本地工作空间',
    })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('rejects a bind when the main-process workspace generation changes during realpath', async () => {
    const deps = createDeps()
    let releaseResolution!: () => void
    const resolutionGate = new Promise<void>((resolve) => {
      releaseResolution = resolve
    })
    deps.resolveLocalWorkspace.mockImplementation(async (workspacePath: string) => {
      await resolutionGate
      return { valid: true, workspacePath }
    })
    registerAgentIpc(deps as never)

    const binding = mockIpcMain.handlers.get('agent:sendMessage')?.(
      { sender: 'trusted' },
      'conversation-generation',
      {
        message: '列出任务',
        workspaceRef: { kind: 'local', path: '/tmp/project' },
      },
    )
    await vi.waitFor(() => expect(deps.resolveLocalWorkspace).toHaveBeenCalledTimes(2))
    deps.setCurrentWorkspacePath('/tmp/other-project')
    releaseResolution()

    await expect(binding).resolves.toEqual({
      success: false,
      error: 'Agent 绑定期间工作空间已发生变化，请重试',
    })
    expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
  })

  it.each(['cclink', 'codexhost'] as const)(
    'keeps a %s workspace out of the local Agent',
    async (transport) => {
      const deps = createDeps()
      registerAgentIpc(deps as never)

      await expect(
        mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
          message: '总结项目',
          workspaceRef: {
            kind: 'remote',
            transport,
            endpointId: 'agent-1',
            workspaceId: 'workspace-1',
            path: '/srv/project',
            label: 'project',
          },
        }),
      ).resolves.toEqual({
        success: false,
        error: '远程工作区不能交给本地 Agent IPC 执行；请从该项目的远程会话面板发送。',
      })
      expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
    },
  )

  it('does not compact a remote conversation through the local Agent', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    await expect(
      mockIpcMain.handlers.get('agent:compactConversation')?.(
        { sender: 'trusted' },
        'conversation-1',
        {
          sessionId: 'session-1',
          configuration: {
            schemaVersion: 1,
            roleRef: { roleId: 'default-assistant', version: 1 },
            revision: 1,
            updatedAt: 1,
          },
          workspaceRef: {
            kind: 'remote',
            transport: 'cclink',
            endpointId: 'agent-1',
            workspaceId: 'workspace-1',
            path: '/srv/project',
          },
        },
      ),
    ).resolves.toEqual({
      success: false,
      error: '远程会话不属于本地 Agent IPC，不能使用本地 Agent 压缩。',
    })
    expect(deps.agentBridge.compactConversation).not.toHaveBeenCalled()
  })

  it('preserves validated image attachments when forwarding to the Agent bridge', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)
    const image = {
      id: 'image-1',
      name: 'screen.png',
      mediaType: 'image/png',
      data: 'AQID',
      size: 3,
    }

    await expect(
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
        message: '分析这张截图',
        images: [image],
      }),
    ).resolves.toEqual({ success: true })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledWith(
      '分析这张截图',
      'conversation-1',
      expect.objectContaining({ images: [image] }),
    )
  })

  it('lists safe role summaries and forwards a validated conversation configuration', async () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)
    deps.agentBridge.listRoles.mockReturnValue([
      {
        roleId: 'default-assistant',
        version: 1,
        source: 'builtin',
        archived: false,
        isLatest: true,
        createdAt: 0,
        label: '默认助手',
        description: '均衡处理一般任务',
        icon: 'assistant',
        goals: ['完成用户任务'],
        suitableFor: [],
        unsuitableFor: [],
        instructions: ['均衡处理任务'],
        boundaries: [],
        examples: [],
        contentHash: '0'.repeat(64),
        recommendedSkillRefs: [],
      },
    ])

    expect(mockIpcMain.handlers.get('agent:listRoles')?.({ sender: 'trusted' })).toEqual([
      {
        roleId: 'default-assistant',
        version: 1,
        source: 'builtin',
        archived: false,
        isLatest: true,
        createdAt: 0,
        label: '默认助手',
        description: '均衡处理一般任务',
        icon: 'assistant',
        goals: ['完成用户任务'],
        suitableFor: [],
        unsuitableFor: [],
        instructions: ['均衡处理任务'],
        boundaries: [],
        examples: [],
        contentHash: '0'.repeat(64),
        recommendedSkillRefs: [],
      },
    ])

    await expect(
      mockIpcMain.handlers.get('agent:sendMessage')?.({ sender: 'trusted' }, 'conversation-1', {
        message: '评估',
        skills: [{ skillId: 'grill-me', version: 1 }],
        configuration: {
          schemaVersion: 1,
          roleRef: { roleId: 'critical-challenger', version: 1 },
          revision: 2,
          updatedAt: 1,
        },
      }),
    ).resolves.toEqual({ success: true })
    expect(deps.agentBridge.sendMessage).toHaveBeenCalledWith(
      '评估',
      'conversation-1',
      expect.objectContaining({
        skills: [{ skillId: 'grill-me', version: 1 }],
        configuration: {
          schemaVersion: 1,
          roleRef: { roleId: 'critical-challenger', version: 1 },
          revision: 2,
          updatedAt: 1,
        },
      }),
    )
  })

  it('lists built-in roles while the Agent backend is unavailable', () => {
    const deps = createDeps()
    registerAgentIpc({ ...deps, getAgentBridge: () => null } as never)

    const roles = mockIpcMain.handlers.get('agent:listRoles')?.({ sender: 'trusted' })

    expect(roles).toHaveLength(7)
    expect(roles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ roleId: 'default-assistant', label: '默认助手' }),
        expect.objectContaining({ roleId: 'technical-architect', label: '技术架构师' }),
      ]),
    )
  })

  it('lists Skills from the Agent registry and falls back while the backend is unavailable', () => {
    const deps = createDeps()
    deps.agentBridge.listSkills.mockReturnValue([
      {
        skillId: 'grill-me',
        version: 1,
        name: 'grill-me',
        label: '方案拷问',
        description: '检查假设和失败路径',
        source: 'builtin',
        available: true,
        contentHash: 'a'.repeat(64),
      },
    ])
    registerAgentIpc(deps as never)

    expect(mockIpcMain.handlers.get('agent:listSkills')?.({ sender: 'trusted' })).toEqual([
      expect.objectContaining({ skillId: 'grill-me', available: true }),
    ])

    mockIpcMain.handlers.clear()
    registerAgentIpc({ ...deps, getAgentBridge: () => null } as never)
    expect(mockIpcMain.handlers.get('agent:listSkills')?.({ sender: 'trusted' })).toEqual([
      expect.objectContaining({ skillId: 'grill-me', source: 'builtin' }),
    ])
  })

  it('blocks archiving the role used as the new-conversation default', () => {
    const deps = createDeps()
    const setArchived = vi.fn()
    registerAgentIpc({
      ...deps,
      getAgentRoleRegistry: () => ({ setArchived }),
      getDefaultAgentRoleRef: () => ({ roleId: 'local-default', version: 2 }),
    } as never)

    expect(
      mockIpcMain.handlers.get('agent:setRoleArchived')?.(
        { sender: 'trusted' },
        'local-default',
        true,
      ),
    ).toEqual({
      success: false,
      error: '该角色是新会话默认角色；请先设置其他默认角色，再归档。',
    })
    expect(setArchived).not.toHaveBeenCalled()
  })

  it('allows archiving a local role that is not the new-conversation default', () => {
    const deps = createDeps()
    const archivedRole = { roleId: 'another-local-role', version: 1, archived: true }
    const setArchived = vi.fn(() => ({ success: true, role: archivedRole }))
    registerAgentIpc({
      ...deps,
      getAgentRoleRegistry: () => ({ setArchived }),
      getDefaultAgentRoleRef: () => ({ roleId: 'local-default', version: 2 }),
    } as never)

    expect(
      mockIpcMain.handlers.get('agent:setRoleArchived')?.(
        { sender: 'trusted' },
        'another-local-role',
        true,
      ),
    ).toEqual({ success: true, role: archivedRole })
    expect(setArchived).toHaveBeenCalledWith('another-local-role', true)
  })

  it('rejects credential-bearing MCP URLs before changing configuration', () => {
    const deps = createDeps()
    registerAgentIpc(deps as never)

    expect(
      mockIpcMain.handlers.get('mcp:addServer')?.(
        { sender: 'trusted' },
        {
          name: 'remote',
          transport: 'http',
          url: 'https://user:secret@example.com/mcp',
          enabled: true,
        },
      ),
    ).toMatchObject({ success: false })
    expect(deps.mcpManager.addServer).not.toHaveBeenCalled()
  })
})

function createDeps() {
  let currentWorkspacePath = '/tmp/project'
  let currentWorkspaceGeneration = 1
  const agentBridge = {
    sendMessage: vi.fn(async () => undefined),
    abort: vi.fn(),
    isBusy: vi.fn(() => false),
    resetSession: vi.fn(),
    supplement: vi.fn().mockResolvedValue({ status: 'received' }),
    getRunStatus: vi.fn(),
    compactConversation: vi.fn(async () => undefined),
    listRoles: vi.fn<() => AgentRoleSummary[]>(() => []),
    listSkills: vi.fn<() => AgentSkillSummary[]>(() => []),
  }
  const mcpManager = {
    addServer: vi.fn(),
  }
  return {
    getHubWorkspacePath: () => undefined,
    trustedRendererGuard: createGuard('trusted'),
    agentBridge,
    mcpManager,
    getAgentBridge: () => agentBridge,
    getMcpClientMgr: () => mcpManager,
    getActiveLocalWorkspace: () => ({
      workspacePath: currentWorkspacePath,
      generation: currentWorkspaceGeneration,
    }),
    setCurrentWorkspacePath: (workspacePath: string) => {
      currentWorkspacePath = workspacePath
      currentWorkspaceGeneration += 1
    },
    resolveLocalWorkspace: vi.fn(async (workspacePath: string) => ({
      valid: true,
      workspacePath,
    })),
    permissionManager: {
      resolveConfirmation: vi.fn(),
      getMode: vi.fn(() => 'auto'),
      setMode: vi.fn(),
    },
  }
}

function createGuard(trustedSender: string) {
  return {
    assert: (event: { sender: string }) => {
      if (event.sender !== trustedSender) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: string }) => event.sender === trustedSender,
  }
}

it('only forwards a resend hint and rejects forged sources and list bodies', async () => {
  const deps = createDeps()
  const resolveSessionList = vi.fn()
  registerAgentIpc({ ...deps, resolveSessionList } as never)
  const send = mockIpcMain.handlers.get('agent:sendMessage')!
  const sender = { sender: 'trusted' }
  const input = {
    message: 'x',
    workspaceRef: { kind: 'local', path: '/tmp/project' },
    resendOf: 'quota',
  }
  for (const key of [
    'source',
    'delegatedTurn',
    'reviewUserMessages',
    'turnSource',
    'reviewSourceId',
  ])
    await expect(async () =>
      send(sender, 'agent-default', { ...input, [key]: true }),
    ).rejects.toThrow()
  await send(sender, 'agent-default', input)
  expect(deps.agentBridge.sendMessage).toHaveBeenCalledOnce()
  expect(deps.agentBridge.sendMessage).toHaveBeenCalledWith(
    'x',
    'agent-default',
    expect.objectContaining({ resendOf: 'quota' }),
  )
  const list = mockIpcMain.handlers.get('agent:resolveSessionList')!
  const row = {
    sessionId: 'agent-default',
    title: 'test',
    runtimeBinding: { kind: 'codex' },
    updatedAt: 1,
    busy: false,
  }
  const response = { requestId: crypto.randomUUID(), sessions: [row] }
  await expect(async () => list({ sender: 'other' }, response)).rejects.toThrow()
  for (const key of ['reply', 'messages', 'parentSessionId', 'workspacePath'])
    await expect(async () =>
      list(sender, { ...response, sessions: [{ ...row, [key]: 'hidden' }] }),
    ).rejects.toThrow()
  await list(sender, response)
  expect(resolveSessionList).toHaveBeenCalledExactlyOnceWith(response)
})

it('checks trusted project, bounded ids, and issues only the main-generated resume through normal access', async () => {
  const { fixture } = await import('../session-delegation/local-test-fixture')
  const deps = createDeps()
  const { open, c, state } = await fixture(undefined, '/tmp/project')
  const child = 'agent-2-target'
  const turn = 'original'
  await state.finishRun(c.id, c.runId, 'succeeded')
  await state.beginRun({ conversationId: child, runId: turn, workspaceKey: c.path })
  await state.finishRun(child, turn, 'succeeded')
  const {
    added: [row, other],
  } = await open.records.trackBatch({
    parent: c.id,
    members: [turn, 'previous'].map((turn) => ({
      child,
      turn,
      origin: 'local' as const,
      kind: 'delegated' as const,
    })),
  })
  await open.records.transition([row.id, other.id], ['pending'], 'restart')
  const issueMachineAccess = vi.fn(async () => undefined)
  const sendMessage = vi.fn(
    async (
      _: string,
      id: string,
      context: import('../agent/message-context').AgentSendMessageContext & {
        resumeAttempt: import('../session-delegation/restart-resume').ResumeAttempt
      },
    ) => {
      const receipt = { conversationId: id, runId: context.runId } as never
      context.resumeAttempt.dispatch('codex', receipt)
      return receipt
    },
  )
  registerAgentIpc({
    ...deps,
    issueMachineAccess,
    getAgentBridge: () => ({ ...deps.agentBridge, sendMessage }),
    resumptions: open.wake.resumptions,
  } as never)
  const sender = { sender: 'trusted' }
  const get = mockIpcMain.handlers.get('agent:getInterruptedDelegations')!
  const dismiss = mockIpcMain.handlers.get('agent:dismissInterruptedDelegations')!
  const send = mockIpcMain.handlers.get('agent:sendMessage')!
  expect(() => get({ sender: 'other' }, c.id)).toThrow('untrusted')
  expect(() => dismiss(sender, c.id, [child])).toThrow()
  expect(() => dismiss(sender, c.id, [row.id, row.id])).toThrow()
  expect((await get(sender, c.id)).items).toMatchObject([
    { id: row.id, action: 'ready' },
    { id: other.id, action: 'review' },
  ])
  deps.setCurrentWorkspacePath('/tmp/other')
  await expect(dismiss(sender, c.id, [row.id])).rejects.toThrow('项目')
  deps.setCurrentWorkspacePath(c.path)
  await dismiss(sender, c.id, [other.id])
  const delegationResume = { operationId: 'op', ids: [row.id] }
  const payload = {
    message: 'INJECTED',
    continuity: { recentMessages: [{ role: 'user', text: 'FORGED' }], tasks: [] },
    workspaceRef: { kind: 'local', path: c.path },
    runId: 'resume',
    delegationResume,
  }
  for (const forged of [
    { ...delegationResume, turn },
    { ...delegationResume, ids: [child] },
    { ...delegationResume, ids: [] },
  ])
    await expect(send(sender, c.id, { ...payload, delegationResume: forged })).rejects.toThrow()
  expect(await send(sender, c.id, { ...payload, resendOf: 'anything' })).toMatchObject({
    success: false,
  })
  expect(
    await send(sender, c.id, { ...payload, skills: [{ skillId: 'example', version: 1 }] }),
  ).toMatchObject({ success: false })
  expect(sendMessage).not.toHaveBeenCalled()
  const a = await send(sender, c.id, payload)
  expect(a).toMatchObject({ success: true })
  expect(await send(sender, c.id, payload)).toEqual(a)
  expect(issueMachineAccess).toHaveBeenCalledOnce()
  expect(sendMessage).toHaveBeenCalledOnce()
  expect(sendMessage.mock.calls[0][0]).not.toContain(payload.message)
  expect(sendMessage.mock.calls[0][0]).toContain(
    'studio_delegate_read ' + child + ' · 轮次 ' + turn,
  )
  expect(sendMessage.mock.calls[0][2].interactiveLocalMessage).toBe(true)
  expect(sendMessage.mock.calls[0][2].continuity).toBeUndefined()
  expect(sendMessage.mock.calls[0][2]).not.toHaveProperty('resumeOperationId')
  expect(a.resumeOperationId).toBe(delegationResume.operationId)
  expect(await get(sender, c.id)).toEqual({ items: [] })
  open.dispose()
})

it('does not bind a foreign conversation to the wrong project on a refused resume', async () => {
  const { fixture } = await import('../session-delegation/local-test-fixture')
  const deps = createDeps()
  const { open, c, state } = await fixture(undefined, '/tmp/project')
  await state.finishRun(c.id, c.runId, 'succeeded')
  const {
    added: [row],
  } = await open.records.trackBatch({
    parent: c.id,
    members: [{ child: 'agent-2-other', turn: 't', origin: 'local', kind: 'observed' }],
  })
  await open.records.transition([row.id], ['pending'], 'restart')
  registerAgentIpc({ ...deps, resumptions: open.wake.resumptions } as never)
  const sender = { sender: 'trusted' }
  const send = mockIpcMain.handlers.get('agent:sendMessage')!
  const get = mockIpcMain.handlers.get('agent:getInterruptedDelegations')!
  const dismiss = mockIpcMain.handlers.get('agent:dismissInterruptedDelegations')!
  deps.setCurrentWorkspacePath('/other')
  await expect(get(sender, c.id)).rejects.toThrow('项目')
  await expect(dismiss(sender, c.id, [row.id])).rejects.toThrow('项目')
  expect(
    await send(sender, c.id, {
      message: 'ignored',
      workspaceRef: { kind: 'local', path: '/other' },
      runId: 'r',
      delegationResume: { ids: [row.id], operationId: 'op' },
    }),
  ).toMatchObject({ success: false })
  expect(deps.agentBridge.sendMessage).not.toHaveBeenCalled()
  deps.setCurrentWorkspacePath(c.path)
  expect((await get(sender, c.id)).items).toMatchObject([{ id: row.id }])
  open.dispose()
})
