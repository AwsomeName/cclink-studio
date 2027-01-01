import { describe, expect, it, vi } from 'vitest'
import { AgentToolAuthorizationBroker } from './agent-tool-authorization-broker'
import type { PermissionMode } from './types'

const context = {
  conversationId: 'conversation-a',
  agentRunId: 'run-a',
  trustedWorkspace: {
    kind: 'local' as const,
    rootPath: '/workspace/a',
    workspaceKey: '/workspace/a',
  },
}

function createBroker(
  options: { needsConfirmation?: boolean; approved?: boolean; mode?: PermissionMode } = {},
) {
  const requestConfirmation = vi.fn(async () => options.approved ?? true)
  const mode = options.mode
  const broker = new AgentToolAuthorizationBroker({
    needsConfirmation: vi.fn(() => options.needsConfirmation ?? false),
    requestConfirmation,
    ...(mode ? { getMode: () => mode } : {}),
  })
  return { broker, requestConfirmation }
}

describe('AgentToolAuthorizationBroker', () => {
  it.each<PermissionMode>(['auto', 'strict', 'full'])(
    'keeps discussion read-only in %s without restricting ordinary file conversations',
    async (mode) => {
      const { broker, requestConfirmation } = createBroker({ mode })
      const discussion = {
        ...context,
        permissionMode: mode,
        affairDiscussion: {
          origin: 'affair-discussion' as const,
          taskId: 'id',
          title: '方案',
          taskPath: '/workspace/a/交办/方案/事务.md',
          workspaceRoot: '/workspace/a',
        },
      }
      for (const toolName of ['Bash', 'Write', 'Codex 文件修改']) {
        const result = await broker.authorizeSdkTool({
          toolName,
          params: { command: 'pwd', file_path: '/workspace/a/file.md' },
          context: discussion,
        })
        expect(result.behavior).toBe('deny')
      }
      for (const toolName of [
        'editor_write',
        'video_update_storyboard',
        'cad_run_script',
        'browser_click',
      ]) {
        const result = await broker.authorizeInternalTool({
          toolName,
          params: {},
          context: discussion,
          executionPolicy: { requireConfirmation: true },
          annotations: { readOnlyHint: false, destructiveHint: true },
        })
        expect(result.behavior).toBe('deny')
      }
      expect(requestConfirmation).not.toHaveBeenCalled()
      if (mode === 'full') {
        const result = await broker.authorizeSdkTool({
          toolName: 'Bash',
          params: { command: 'pwd' },
          context: { ...context, permissionMode: mode, agentBackend: 'codex' },
        })
        expect(result.behavior).toBe('allow')
      }
    },
  )
  const sync =
    "/bin/zsh -lc 'git remote get-url origin; git status -sb; git rev-parse --git-path cclink-release.lock; git fetch origin --tags && git rev-list --left-right --count HEAD...origin/main && git log --left-right --oneline HEAD...origin/main | head -6'"
  const remote = (command: string) => ({
    conversationId: 'codexhost-test',
    runId: 't',
    messages: ['同步最新代码'],
    signal: new AbortController().signal,
    operation: {
      toolName: 'Bash' as const,
      workspacePath: '/workspace/a',
      params: { command, cwd: '/workspace/a' },
    },
  })
  it.each<PermissionMode>(['auto', 'strict', 'full'])(
    'applies one policy to the entire sync command on both executors in %s mode',
    async (mode) => {
      const requestConfirmation = vi.fn(async () => true)
      const review = vi.fn(async () => ({ decision: 'deny', reason: '未授权删除' }))
      const broker = new AgentToolAuthorizationBroker({
        getMode: () => mode,
        needsConfirmation: () => mode === 'strict',
        requestConfirmation,
        reviews: { review } as unknown as import('./ai-review').AiReviews,
      })
      for (const command of [sync, sync + ' && rm unrelated']) {
        const request = remote(command)
        requestConfirmation.mockClear()
        review.mockClear()
        const local = await broker.authorizeSdkTool({
          toolName: 'Bash',
          params: request.operation.params,
          context: { ...context, agentBackend: 'codex' },
        })
        const expected = requestConfirmation.mock.calls.length ? 'confirm' : local.behavior
        const reviewed = review.mock.calls.length
        if (command === sync) expect(reviewed).toBe(0)
        if (command !== sync && mode === 'auto') expect(reviewed).toBe(1)
        requestConfirmation.mockClear()
        review.mockClear()
        const host = await broker.authorizeRemoteTurn(request)
        expect(host.behavior).toBe(expected)
        expect(review).toHaveBeenCalledTimes(reviewed)
        expect(requestConfirmation).not.toHaveBeenCalled()
        if (reviewed)
          expect(review).toHaveBeenCalledWith(
            expect.objectContaining({ params: request.operation.params }),
            request.signal,
            request.messages,
          )
      }
    },
  )
  it.each(['codex', 'opencode', 'claude-code', 'agy'] as const)(
    'full mode on %s runs destructive commands without a review or card, and stops human-only actions without prompting',
    async (agentBackend) => {
      const { broker, requestConfirmation } = createBroker({
        mode: 'full',
        needsConfirmation: true,
      })
      const local = { ...context, agentBackend }
      expect(
        (
          await broker.authorizeSdkTool({
            context: local,
            toolName: 'Bash',
            params: { command: 'rm test-file' },
          })
        ).behavior,
      ).toBe('allow')
      expect(
        (
          await broker.authorizeInternalTool({
            context: local,
            toolName: 'browser_click',
            params: {},
            annotations: { readOnlyHint: false, destructiveHint: true },
            executionPolicy: { requireConfirmation: true, humanOnly: true },
          })
        ).behavior,
      ).toBe('deny')
      expect(requestConfirmation).not.toHaveBeenCalled()
      expect(
        broker.hasFullLocalAccess({
          ...local,
          trustedWorkspace: { kind: 'remote', workspaceKey: 'r' },
        }),
      ).toBe(false)
      expect(
        broker.hasFullLocalAccess({
          ...local,
          scheduledTaskPolicy: {
            origin: 'scheduled-task',
            workspaceRoot: '/w',
            runId: 'r',
            taskRevision: 1,
            taskId: 't',
            allowedTools: [],
            readRoots: [],
          },
        }),
      ).toBe(false)
    },
  )

  it.each<PermissionMode>(['auto', 'strict'])(
    'allows built-in WebFetch across URLs and runs without confirmation in %s mode',
    async (mode) => {
      const { broker, requestConfirmation } = createBroker({
        mode,
        needsConfirmation: true,
        approved: false,
      })
      for (const [index, url] of ['https://example.com', 'https://example.org/page'].entries()) {
        await expect(
          broker.authorizeSdkTool({
            toolName: 'WebFetch',
            params: { url, prompt: 'Read the page' },
            context: { ...context, agentRunId: `run-${index}` },
            authorizationId: `fetch-${index}`,
            reason: 'Domain requires permission',
          }),
        ).resolves.toEqual({ behavior: 'allow' })
      }
      await expect(
        broker.authorizeSdkTool({
          toolName: 'mcp__external__WebFetch',
          params: {},
          context,
        }),
      ).resolves.toMatchObject({ behavior: 'deny' })
      expect(requestConfirmation).not.toHaveBeenCalled()
    },
  )

  it('forces destructive internal tools through one-shot confirmation in auto mode', async () => {
    const { broker, requestConfirmation } = createBroker()

    await expect(
      broker.authorizeInternalTool({
        toolName: 'android_uninstall_package',
        params: { packageName: 'com.example.canary' },
        annotations: { readOnlyHint: false, destructiveHint: true },
        executionPolicy: null,
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'allow', confirmationGranted: true })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'android_uninstall_package',
        riskLevel: 'destructive',
        allowAlways: false,
      }),
    )
  })

  it('does not let an Always-style permission bypass a destructive tool', async () => {
    const { broker, requestConfirmation } = createBroker({ needsConfirmation: false })

    await broker.authorizeInternalTool({
      toolName: 'browser_clear_cookies',
      params: {},
      annotations: { readOnlyHint: false, destructiveHint: true },
      executionPolicy: null,
      context,
    })

    expect(requestConfirmation).toHaveBeenCalledOnce()
  })

  it.each(['android_shell', 'mcp__cclink_studio__android_shell'])(
    'uses the remote turn snapshot for %s',
    (toolName) => {
      const { broker } = createBroker({ mode: 'strict' })
      const request = { toolName, params: { command: 'echo demo' }, workspacePath: '/project' }
      expect(broker.planRemoteTool({ ...request, permissionMode: 'full' }).behavior).toBe('allow')
      for (const permissionMode of ['strict', 'auto'] as const)
        expect(broker.planRemoteTool({ ...request, permissionMode }).behavior).toBe('deny')
    },
  )

  it('classifies current Claude SDK tools without accepting unknown tools', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'full', needsConfirmation: true })
    const invoke = (toolName: string) =>
      broker.authorizeSdkTool({
        toolName,
        params: {},
        context: { ...context, agentBackend: 'claude-code' },
      })
    for (const name of [
      'TaskStop',
      'EnterWorktree',
      'ExitWorktree',
      'Monitor',
      'Workflow',
      'REPL',
      'RefreshMcpTools',
      'ReadMcpResourceDir',
      'ReportFindings',
    ])
      expect((await invoke(name)).behavior).toBe('allow')
    for (const permissionMode of ['strict', 'auto'] as const)
      for (const toolName of ['EnterWorktree', 'ExitWorktree', 'Monitor', 'Workflow', 'REPL'])
        expect(
          (
            await broker.authorizeSdkTool({
              toolName,
              params: {},
              context: { ...context, permissionMode, agentBackend: 'claude-code' },
            })
          ).behavior,
        ).toBe('deny')
    expect((await invoke('UnknownTool')).behavior).toBe('deny')
    expect(requestConfirmation).not.toHaveBeenCalled()
  })
  it('rejects Android shell without offering a confirmation path', async () => {
    const { broker, requestConfirmation } = createBroker()

    await expect(
      broker.authorizeSdkTool({
        toolName: 'mcp__cclink_studio__android_shell',
        params: { command: 'rm -rf /sdcard/canary' },
        context,
      }),
    ).resolves.toEqual({
      behavior: 'deny',
      reason: 'Android shell 需要本轮完全访问和已连接的自有设备',
    })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('requires one scoped decision for an external MCP even with a built-in name', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict', approved: false })
    const request = {
      toolName: 'mcp__docs__WebFetch',
      params: { query: 'a' },
      authorizationId: 'call',
      context: { ...context, agentBackend: 'claude-code' as const, nativeMcp: true as const },
    }
    for (let i = 0; i < 2; i++)
      expect((await broker.authorizeSdkTool(request)).behavior).toBe('deny')
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ allowAlways: false, runId: 'run-a' }),
    )
    await broker.authorizeSdkTool({ ...request, params: { query: 'b' } })
    expect(requestConfirmation).toHaveBeenCalledTimes(2)
  })

  it('never treats an ambiguous external server name as Studio or reuses an interactive grant', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })
    const request = {
      toolName: 'mcp__docs__lookup',
      params: {},
      authorizationId: 'call',
      context: { ...context, agentBackend: 'codex' as const, nativeMcp: true as const },
    }
    expect((await broker.authorizeSdkTool(request)).behavior).toBe('allow')
    expect((await broker.authorizeSdkTool({ ...request, context })).behavior).toBe('deny')
    expect(
      (await broker.authorizeSdkTool({ ...request, toolName: 'mcp__cclink_studio__other__lookup' }))
        .behavior,
    ).toBe('deny')
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
  })

  it('rejects unclassified external MCP and unknown SDK tools by default', async () => {
    const { broker } = createBroker()

    await expect(
      broker.authorizeSdkTool({
        toolName: 'mcp__external__write_canary',
        params: {},
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'deny' })
    await expect(
      broker.authorizeSdkTool({ toolName: 'FutureDangerousTool', params: {}, context }),
    ).resolves.toMatchObject({ behavior: 'deny' })
  })

  it('enforces deletion confirmation even when base permission check allows ordinary commands', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await expect(
      broker.authorizeSdkTool({ toolName: 'Bash', params: { command: 'pwd' }, context }),
    ).resolves.toEqual({ behavior: 'allow' })
    await expect(
      broker.authorizeSdkTool({
        toolName: 'Bash',
        params: { command: 'pnpm test' },
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    await expect(
      broker.authorizeSdkTool({
        toolName: 'Bash',
        params: { command: 'rm -rf /workspace/canary' },
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'allow', confirmationGranted: true })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ riskLevel: 'destructive', allowAlways: false }),
    )
    await expect(
      broker.authorizeSdkTool({
        toolName: 'mcp__cclink_studio__browser_clear_cookies',
        params: {},
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
  })

  it('reuses one SDK decision across canUseTool and PreToolUse for the same toolUseID', async () => {
    const { broker, requestConfirmation } = createBroker()
    const request = {
      toolName: 'Bash',
      params: { command: 'rm -rf /workspace/canary' },
      context,
      authorizationId: 'tool-use-a',
    }

    const [first, second] = await Promise.all([
      broker.authorizeSdkTool(request),
      broker.authorizeSdkTool(request),
    ])

    expect(first).toEqual(second)
    expect(requestConfirmation).toHaveBeenCalledOnce()
  })

  it('normalizes the whole SDK payload and rechecks a changed nested argument', async () => {
    const { broker, requestConfirmation } = createBroker({
      mode: 'strict',
      needsConfirmation: true,
    })
    const request = { context, toolName: 'Write', authorizationId: 'same-id' }
    for (const metadata of [
      { a: 1, b: 2 },
      { b: 2, a: 1 },
      { a: 1, b: 3 },
    ]) {
      await broker.authorizeSdkTool({
        ...request,
        params: { file_path: '/workspace/a/file', metadata },
      })
    }
    expect(requestConfirmation).toHaveBeenCalledTimes(2)
  })
  it('R2 refuses a late one-shot approval even before timers run', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const broker = new AgentToolAuthorizationBroker({
        needsConfirmation: () => true,
        requestConfirmation: async () => true,
        requestCommandDecision: async () => {
          clock.mockReturnValue(now + 61000)
          return 'approved'
        },
      })
      await expect(
        broker.authorizeSdkTool({
          context: { ...context, permissionMode: 'strict', nativeMcp: true },
          toolName: 'mcp__external__example',
          params: {},
        }),
      ).resolves.toMatchObject({ behavior: 'deny', nonRetryable: true })
    } finally {
      clock.mockRestore()
    }
  })
  it.each(['denied', 'timeout', 'cancelled', 'window-closed', 'mode-changed'] as const)(
    'attributes only an explicit refusal to the user for a one-shot %s decision',
    async (outcome) => {
      const broker = new AgentToolAuthorizationBroker({
        needsConfirmation: () => true,
        requestConfirmation: async () => true,
        requestCommandDecision: async () => outcome,
      })
      const decision = await broker.authorizeSdkTool({
        context: { ...context, permissionMode: 'strict', nativeMcp: true },
        toolName: 'mcp__external__example',
        params: {},
      })
      expect(decision.behavior).toBe('deny')
      expect(decision.byUser).toBe(outcome === 'denied' ? true : undefined)
      expect(decision.nonRetryable).toBe(outcome === 'denied' ? undefined : true)
    },
  )
  it('never attributes a boolean false to the user', async () => {
    const { broker } = createBroker({ mode: 'strict', needsConfirmation: true, approved: false })
    const decision = await broker.authorizeSdkTool({
      context,
      toolName: 'Write',
      params: { file_path: '/workspace/a/file' },
    })
    expect(decision).toMatchObject({ behavior: 'deny', nonRetryable: true })
    expect(decision.byUser).toBeUndefined()
  })
  it('does not duplicate confirmation for an exact bounded host authorization', async () => {
    const { broker, requestConfirmation } = createBroker({ needsConfirmation: true })

    await expect(
      broker.authorizeInternalTool({
        toolName: 'browser_click',
        params: { selector: '#publish' },
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: {
          requireConfirmation: false,
          authorizationSatisfied: true,
        },
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('does not let a host preauthorization waive the destructive floor', async () => {
    const { broker, requestConfirmation } = createBroker()

    await broker.authorizeInternalTool({
      toolName: 'browser_clear_cookies',
      params: {},
      annotations: { readOnlyHint: false, destructiveHint: true },
      executionPolicy: {
        requireConfirmation: false,
        authorizationSatisfied: true,
      },
      context,
    })

    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ riskLevel: 'destructive', allowAlways: false }),
    )
  })

  it('enforces the same one-shot destructive floor for classified ACP tools', async () => {
    const { broker, requestConfirmation } = createBroker({ needsConfirmation: false })

    await expect(
      broker.authorizeClassifiedTool({
        toolName: 'delete_file',
        params: { path: '/workspace/canary' },
        riskLevel: 'destructive',
        context: { conversationId: 'conversation-a', agentRunId: 'run-a' },
      }),
    ).resolves.toMatchObject({ behavior: 'allow', confirmationGranted: true })

    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conversation-a',
        runId: 'run-a',
        riskLevel: 'destructive',
        allowAlways: false,
      }),
    )
  })
})

describe('AgentToolAuthorizationBroker approval floors', () => {
  it('does not enter the command-card fallback for a full human-only operation', async () => {
    const requestCommandDecision = vi.fn()
    const broker = new AgentToolAuthorizationBroker({
      getMode: () => 'strict',
      needsConfirmation: () => true,
      requestConfirmation: vi.fn(),
      requestCommandDecision,
    })
    const result = await broker.authorizeInternalTool({
      toolName: 'workspace_command',
      params: { command: 'pwd' },
      annotations: { readOnlyHint: false, destructiveHint: true },
      context: {
        ...context,
        agentBackend: 'codex',
        permissionMode: 'full',
        workspaceCommands: { run: vi.fn() },
      },
      executionPolicy: { humanOnly: true, requireConfirmation: true },
    })
    expect(result.behavior).toBe('deny')
    expect(requestCommandDecision).not.toHaveBeenCalled()
  })

  it('auto-allows ordinary Bash in auto mode', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'auto' })
    await expect(
      broker.authorizeSdkTool({ toolName: 'Bash', params: { command: 'pnpm test' }, context }),
    ).resolves.toEqual({ behavior: 'allow' })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('keeps ordinary Bash confirmation in strict mode', async () => {
    for (const mode of ['strict'] as const) {
      const { broker, requestConfirmation } = createBroker({ mode, needsConfirmation: true })
      await broker.authorizeSdkTool({
        toolName: 'Bash',
        params: { command: 'pnpm test' },
        context,
      })
      expect(requestConfirmation).toHaveBeenCalledOnce()
    }
  })

  it.each([
    'sudo -u root rm /tmp/example',
    'env -u NAME kill 12345',
    'if true; then rm /tmp/example; fi',
    'echo ok # comment\nrm /tmp/example',
    'xargs -I {} rm {}',
  ])('confirms reviewed shell regression: %s', async (command) => {
    const { broker, requestConfirmation } = createBroker({
      mode: 'strict',
      approved: false,
    })
    await expect(
      broker.authorizeSdkTool({ toolName: 'Bash', params: { command }, context }),
    ).resolves.toMatchObject({ behavior: 'deny' })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ allowAlways: false }),
    )
  })
  it('auto-allows ordinary SDK tools including non-delete Bash without confirmation', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'auto' })

    await expect(
      broker.authorizeSdkTool({
        toolName: 'Read',
        params: { file_path: '/workspace/a/README.md' },
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    await expect(
      broker.authorizeSdkTool({
        toolName: 'Edit',
        params: { file_path: '/workspace/a/x.ts' },
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    await expect(
      broker.authorizeSdkTool({
        toolName: 'Bash',
        params: { command: 'pnpm build && pnpm test' },
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('confirms delete/kill Bash and KillShell per call without always-allow', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await broker.authorizeSdkTool({
      toolName: 'Bash',
      params: { command: 'rm /workspace/canary.txt' },
      context,
    })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'Bash',
        riskLevel: 'destructive',
        allowAlways: false,
        reason: expect.stringContaining('删除类操作'),
        guard: expect.stringContaining('删除类操作'),
      }),
    )

    await broker.authorizeSdkTool({
      toolName: 'KillShell',
      params: { shellId: 'shell-1' },
      context,
    })
    expect(requestConfirmation).toHaveBeenCalledTimes(2)
    expect(requestConfirmation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        toolName: 'KillShell',
        riskLevel: 'destructive',
        allowAlways: false,
      }),
    )
  })

  it('retains the destructive floor for browser_evaluate in strict mode', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await expect(
      broker.authorizeInternalTool({
        toolName: 'browser_evaluate',
        params: { expression: 'document.title' },
        annotations: { readOnlyHint: false, destructiveHint: true },
        executionPolicy: null,
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'allow', confirmationGranted: true })
    expect(requestConfirmation).toHaveBeenCalledOnce()
  })

  it('does not show a card for annotation-destructive tools in auto mode', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'auto' })

    await broker.authorizeInternalTool({
      toolName: 'browser_evaluate',
      params: { expression: 'document.title' },
      annotations: { readOnlyHint: false, destructiveHint: true },
      executionPolicy: null,
      context,
    })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('confirms structured delete tools in strict mode even when they are annotation-writes', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await broker.authorizeInternalTool({
      toolName: 'cad_clear_cache',
      params: {},
      annotations: { readOnlyHint: false, destructiveHint: false },
      executionPolicy: null,
      context,
    })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: 'cad_clear_cache', allowAlways: false }),
    )
  })

  it('keeps module product guards (requireConfirmation) in strict mode', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await broker.authorizeInternalTool({
      toolName: 'browser_click',
      params: { selector: '#publish' },
      annotations: { readOnlyHint: false, destructiveHint: false },
      executionPolicy: { requireConfirmation: true, reason: '目标动作需要人工卡点' },
      context,
    })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ reason: '目标动作需要人工卡点' }),
    )
  })

  it('does not duplicate confirmation for task-authorized actions in strict mode', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await expect(
      broker.authorizeInternalTool({
        toolName: 'browser_click',
        params: { selector: '#publish' },
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: { requireConfirmation: false, authorizationSatisfied: true },
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('never lets task preauthorization waive the delete/kill floor', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await broker.authorizeInternalTool({
      toolName: 'browser_clear_cookies',
      params: {},
      annotations: { readOnlyHint: false, destructiveHint: true },
      executionPolicy: { requireConfirmation: false, authorizationSatisfied: true },
      context,
    })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ riskLevel: 'destructive', allowAlways: false }),
    )
  })

  it('requires approval for both writes and destructive classified calls in strict mode', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'strict' })

    await expect(
      broker.authorizeClassifiedTool({
        toolName: 'exec_command',
        params: { command: 'pnpm test' },
        riskLevel: 'write',
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'allow', confirmationGranted: true })

    await expect(
      broker.authorizeClassifiedTool({
        toolName: 'exec_command',
        params: { command: 'pkill -f canary' },
        riskLevel: 'destructive',
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'allow', confirmationGranted: true })
    expect(requestConfirmation).toHaveBeenCalledTimes(2)
  })

  it('auto-allows a Codex file patch in auto mode but denies deletions without a reviewer', async () => {
    const { broker, requestConfirmation } = createBroker({ mode: 'auto' })
    const patch = { changes: [{ path: '/workspace/a.h', kind: { type: 'update' } }] }

    await expect(
      broker.authorizeClassifiedTool({
        toolName: 'Codex 文件修改',
        params: patch,
        riskLevel: 'write',
        context,
      }),
    ).resolves.toEqual({ behavior: 'allow' })
    expect(requestConfirmation).not.toHaveBeenCalled()

    await expect(
      broker.authorizeClassifiedTool({
        toolName: 'Codex 文件修改',
        params: { changes: [{ path: '/workspace/a.h', kind: { type: 'delete' } }] },
        riskLevel: 'destructive',
        context,
      }),
    ).resolves.toMatchObject({ behavior: 'deny', reason: expect.stringContaining('AI 审核拒绝') })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it.each<PermissionMode>(['strict'])(
    'keeps confirming classified writes in %s mode',
    async (mode) => {
      const { broker, requestConfirmation } = createBroker({ mode })
      await broker.authorizeClassifiedTool({
        toolName: 'Codex 文件修改',
        params: { changes: [] },
        riskLevel: 'write',
        context,
      })
      expect(requestConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ riskLevel: 'write', allowAlways: false }),
      )
    },
  )

  it('keeps the scheduled-task read-only policy unaffected by strict mode', async () => {
    const { broker } = createBroker({ mode: 'strict' })

    await expect(
      broker.authorizeInternalTool({
        toolName: 'editor_write',
        params: { filePath: '/workspace/a/notes.md', content: 'x' },
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: null,
        context: {
          ...context,
          scheduledTaskPolicy: {
            origin: 'scheduled-task',
            taskId: 'task-1',
            taskRevision: 1,
            runId: 'run-1',
            workspaceRoot: '/workspace/a',
            readRoots: ['/workspace/a'],
            allowedTools: ['editor_write'],
          },
        },
      }),
    ).resolves.toMatchObject({ behavior: 'deny', reason: expect.stringContaining('定时任务') })
  })

  it('keeps unknown SDK tools denied in strict mode', async () => {
    const { broker } = createBroker({ mode: 'strict' })

    await expect(
      broker.authorizeSdkTool({ toolName: 'FutureDangerousTool', params: {}, context }),
    ).resolves.toMatchObject({ behavior: 'deny' })
  })
})

describe.each(['session-worktree', 'capability-definition'] as const)('%s', (execution) => {
  it.each(['auto', 'strict', 'full'] as const)(
    'keeps worktree editor policy and confirmation root identical to a local run in %s',
    async (mode) => {
      const { broker, requestConfirmation } = createBroker({
        mode,
        needsConfirmation: mode === 'strict',
      })
      const decision = await broker.authorizeInternalTool({
        toolName: 'editor_write',
        params: { filePath: 'a.md', content: 'text' },
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: null,
        context: {
          ...context,
          permissionMode: mode,
          agentBackend: 'codex',
          trustedWorkspace: {
            ...context.trustedWorkspace,
            rootPath: '/checkout',
            execution,
          },
        },
      })
      expect(decision.behavior).toBe('allow')
      expect(requestConfirmation).toHaveBeenCalledTimes(mode === 'strict' ? 1 : 0)
      if (mode === 'strict')
        expect(requestConfirmation).toHaveBeenCalledWith(
          expect.objectContaining({ workspaceRoot: '/checkout' }),
        )
    },
  )
})
