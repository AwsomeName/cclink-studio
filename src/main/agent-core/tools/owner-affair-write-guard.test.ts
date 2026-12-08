import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentToolAuthorizationBroker } from './agent-tool-authorization-broker'
import { setOwnerAffairWriteHost } from './owner-affair-write-guard'

const affair = {
  id: 'aff-1',
  title: 'Ibex 源码入门',
  ownerName: '研究员',
  path: '/space/Owner 事务/Ibex',
}
const context = (conversationId: string) => ({
  conversationId,
  agentRunId: 'run-1',
  trustedWorkspace: { kind: 'local' as const, rootPath: '/space', workspaceKey: '/space' },
})
function setup(approved: boolean) {
  const pause = vi.fn(async () => {})
  setOwnerAffairWriteHost({
    authority: async () => ({
      ownerId: 'bot',
      level: 'full',
      cwd: affair.path,
      project: '/space',
      affairId: affair.id,
      writable: [affair.path],
      protected: [],
      externalEvidence: false,
    }),
    audit: async () => {},
    engaged: async () => [affair],
    pause,
  })
  const requestConfirmation = vi.fn(async () => approved)
  const broker = new AgentToolAuthorizationBroker({
    needsConfirmation: vi.fn(() => false),
    requestConfirmation,
  })
  return { broker, pause, requestConfirmation }
}
afterEach(() => setOwnerAffairWriteHost(null))

describe('先提示暂停 (ADR 0039)', () => {
  it.each([
    ['editor_mkdir', { paths: ['Owner 事务/Ibex/new'] }],
    ['editor_move', { moves: [{ sourcePath: 'Owner 事务/Ibex/note', targetPath: 'out' }] }],
    ['editor_move', { moves: [{ sourcePath: 'note', targetPath: 'Owner 事务/Ibex/out' }] }],
  ] as const)('pauses before nested batch paths for %s', async (toolName, params) => {
    const { broker, pause } = setup(true)
    expect(
      (
        await broker.authorizeInternalTool({
          toolName,
          params,
          context: context('plain-chat'),
          annotations: { readOnlyHint: false, destructiveHint: false },
          executionPolicy: null,
        })
      ).behavior,
    ).toBe('allow')
    expect(pause).toHaveBeenCalledOnce()
  })
  it('asks to pause the Owner before an ordinary conversation edits its affair, and pauses on yes', async () => {
    const { broker, pause, requestConfirmation } = setup(true)
    await expect(
      broker.authorizeSdkTool({
        toolName: 'Write',
        params: { file_path: 'Owner 事务/Ibex/简报.md', content: 'x' },
        context: context('plain-chat'),
      }),
    ).resolves.toMatchObject({ behavior: 'allow' })
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: expect.stringContaining('研究员 正在处理「Ibex 源码入门」'),
      }),
    )
    expect(pause).toHaveBeenCalledWith('aff-1', {
      conversationId: 'plain-chat',
      paths: ['简报.md'],
    })
  })

  it('refuses the write and leaves the Owner running when the user says no', async () => {
    const { broker, pause } = setup(false)
    const result = await broker.authorizeSdkTool({
      toolName: 'Edit',
      params: { file_path: '/space/Owner 事务/Ibex/简报.md' },
      context: context('plain-chat'),
    })
    expect(result.behavior).toBe('deny')
    expect(pause).not.toHaveBeenCalled()
  })

  it('does not ask the affair’s own Owner sessions or writes elsewhere', async () => {
    const { broker, requestConfirmation } = setup(false)
    await expect(
      broker.authorizeInternalTool({
        toolName: 'editor_write',
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: null,
        params: { filePath: '/space/Owner 事务/Ibex/简报.md' },
        context: context('owner-aff-1-a'),
      }),
    ).resolves.toMatchObject({ behavior: 'allow' })
    await expect(
      broker.authorizeSdkTool({
        toolName: 'Write',
        params: { file_path: '/space/notes/todo.md' },
        context: context('plain-chat'),
      }),
    ).resolves.toMatchObject({ behavior: 'allow' })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })
})
