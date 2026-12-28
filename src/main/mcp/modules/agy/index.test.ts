import { describe, expect, it, vi } from 'vitest'
import type {
  AgyDelegationRequest,
  AgyDelegationResult,
  AgyDelegationService,
} from '../../../agent/agy-delegation-service'
import type { ToolExecutionContext } from '../../types'
import { AgyToolModule } from './index'

function createMockService(result?: AgyDelegationResult) {
  const delegate = vi.fn(
    async (_request: AgyDelegationRequest): Promise<AgyDelegationResult> =>
      result ?? {
        ok: true,
        agyVersion: '1.5.18',
        durationMs: 120,
        reply: '评估完成',
        changedFiles: [],
        commands: [],
        deniedActions: [],
      },
  )
  const service = { delegate } as unknown as AgyDelegationService
  return { service, delegate }
}

describe('AgyToolModule', () => {
  it('is visible only to normal codex and claude-code sessions and hidden from restricted policies or owner/decision runs', () => {
    const { service } = createMockService()
    const module = new AgyToolModule(service)

    expect(
      module.isVisible({ agentBackend: 'codex', ownerSession: { ownerId: 'bot', affairId: null } }),
    ).toBe(false)
    expect(
      module.isVisible({
        agentBackend: 'claude-code',
        ownerDeskFiles: { workspace: '/project', readRoots: [], deniedRoots: [] },
      }),
    ).toBe(false)
    expect(module.isVisible(undefined)).toBe(false)
    expect(module.isVisible({})).toBe(false)
    const trustedWorkspace = {
      kind: 'local' as const,
      rootPath: '/project',
      workspaceKey: '/project',
    }
    expect(module.isVisible({ agentBackend: 'codex', trustedWorkspace })).toBe(true)
    expect(module.isVisible({ agentBackend: 'claude-code', trustedWorkspace })).toBe(true)

    expect(
      module.isVisible({
        agentBackend: 'codex',
        webSearchSource: 'owner',
      }),
    ).toBe(false)
    expect(
      module.isVisible({
        agentBackend: 'claude-code',
        webSearchSource: 'decision',
      }),
    ).toBe(false)

    expect(
      module.isVisible({
        agentBackend: 'codex',
        scheduledTaskPolicy: {
          origin: 'scheduled-task',
          taskId: 't1',
          taskRevision: 1,
          runId: 'r1',
          workspaceRoot: '/proj',
          readRoots: ['/proj'],
          allowedTools: [],
        },
      }),
    ).toBe(false)

    expect(
      module.isVisible({
        agentBackend: 'codex',
        workTaskPolicy: {
          origin: 'work-task',
          taskId: 'w1',
          title: 'Short work',
          taskPath: '/proj/task.md',
          workspaceRoot: '/proj',
          writablePaths: ['/proj/out.md'],
          writableLabels: ['out.md'],
        },
      }),
    ).toBe(false)

    expect(
      module.isVisible({
        agentBackend: 'claude-code',
        articlePublishingPolicy: {
          origin: 'article-publishing',
          workspaceId: 'ws1',
          affairId: 'af1',
          attemptId: 'at1',
          executionGeneration: 1,
          launchOperationId: 'op1',
        },
      }),
    ).toBe(false)

    expect(
      module.isVisible({
        agentBackend: 'claude-code',
        imageResearchPolicy: {
          origin: 'image-research',
          workspaceId: 'ws1',
          affairId: 'af1',
          attemptId: 'at1',
          executionGeneration: 1,
          launchOperationId: 'op1',
        },
      }),
    ).toBe(false)
  })

  it('requires a local project, explains its absence, and keeps full-access local Bots', async () => {
    const { service, delegate } = createMockService()
    const module = new AgyToolModule(service)
    const withoutProject: ToolExecutionContext[] = [
      { agentBackend: 'codex' },
      {
        agentBackend: 'codex',
        permissionMode: 'full',
        trustedWorkspace: { kind: 'global', workspaceKey: null },
      },
      {
        agentBackend: 'codex',
        trustedWorkspace: { kind: 'remote', workspaceKey: 'remote://ws-1' },
      },
    ]
    for (const context of withoutProject) {
      expect(module.isVisible(context)).toBe(false)
      expect(module.unavailableReason(context)).toContain('AGY_NO_LOCAL_WORKSPACE')
      await module.execute('agy_delegate', { task: '评估', mode: 'review' }, context)
      expect(delegate).toHaveBeenLastCalledWith(expect.objectContaining({ projectRoot: null }))
    }

    const bot: ToolExecutionContext = {
      agentBackend: 'codex',
      permissionMode: 'full',
      conversationId: 'owner-desk-bot',
      ownerSession: { ownerId: 'bot', affairId: null },
      trustedWorkspace: { kind: 'local', rootPath: '/project', workspaceKey: '/project' },
    }
    expect(module.isVisible(bot)).toBe(false)
    expect(module.unavailableReason(bot)).toBeUndefined()
    expect(module.isVisible({ ...bot, permissionMode: 'auto' })).toBe(false)
  })
  it('derives projectRoot strictly from trustedWorkspace and ignores any path arguments from the model', async () => {
    const { service, delegate } = createMockService()
    const module = new AgyToolModule(service)
    const abortController = new AbortController()

    const localContext: ToolExecutionContext = {
      conversationId: 'conv-local',
      agentBackend: 'codex',
      trustedWorkspace: {
        kind: 'local',
        rootPath: '/Users/dev/trusted-project',
        workspaceKey: '/Users/dev/trusted-project',
      },
      abortSignal: abortController.signal,
    }

    const out = await module.execute(
      'agy_delegate',
      {
        task: '评估项目架构',
        mode: 'review',
        context: '关注模块边界',
        projectRoot: '/etc',
        cwd: '/Users/dev/untrusted',
        path: '/tmp/hack',
      },
      localContext,
    )

    expect(out).toMatchObject({ ok: true, reply: '评估完成' })
    expect(delegate).toHaveBeenCalledTimes(1)
    expect(delegate).toHaveBeenCalledWith({
      parentConversationId: 'conv-local',
      projectRoot: '/Users/dev/trusted-project',
      task: '评估项目架构',
      context: '关注模块边界',
      mode: 'review',
      signal: abortController.signal,
    })

    const remoteContext: ToolExecutionContext = {
      agentBackend: 'claude-code',
      trustedWorkspace: {
        kind: 'remote',
        workspaceKey: 'remote://ws-1',
      },
    }
    await module.execute(
      'agy_delegate',
      {
        task: '修改文档',
        mode: 'edit',
        projectRoot: '/Users/dev/trusted-project',
      },
      remoteContext,
    )
    expect(delegate).toHaveBeenLastCalledWith({
      parentConversationId: 'unknown',
      projectRoot: null,
      task: '修改文档',
      mode: 'edit',
      signal: undefined,
    })
  })

  it('validates task, mode, and context bounds before invoking AgyDelegationService', async () => {
    const { service, delegate } = createMockService()
    const module = new AgyToolModule(service)
    const context: ToolExecutionContext = {
      conversationId: 'conv-1',
      agentBackend: 'codex',
      trustedWorkspace: {
        kind: 'local',
        rootPath: '/Users/dev/proj',
        workspaceKey: '/Users/dev/proj',
      },
    }

    await expect(
      module.execute('agy_delegate', { task: '   ', mode: 'review' }, context),
    ).resolves.toMatchObject({ ok: false, code: 'AGY_INVALID_INPUT' })

    await expect(
      module.execute('agy_delegate', { task: 'a'.repeat(20_001), mode: 'review' }, context),
    ).resolves.toMatchObject({ ok: false, code: 'AGY_INVALID_INPUT' })

    await expect(
      module.execute('agy_delegate', { task: 'ok', mode: 'patch' }, context),
    ).resolves.toMatchObject({ ok: false, code: 'AGY_INVALID_INPUT' })

    await expect(
      module.execute(
        'agy_delegate',
        { task: 'ok', mode: 'review', context: 'c'.repeat(64_001) },
        context,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'AGY_INVALID_INPUT' })

    await expect(
      module.execute('agy_delegate', { task: 'ok', mode: 'review', context: 123 }, context),
    ).resolves.toMatchObject({ ok: false, code: 'AGY_INVALID_INPUT' })

    expect(delegate).not.toHaveBeenCalled()
  })
})
