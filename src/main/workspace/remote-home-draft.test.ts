import { RemoteProjectFiles } from '../fs/remote-project-files'
import { expect, it, vi } from 'vitest'
import { draftRemoteHome as draft } from './remote-home-draft'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CodexHostSessionView } from '../../shared/codexhost-session'
const ref = remoteWorkspaceRef(
  { endpointId: 'mac', path: '/remote/demo', workspaceId: '/remote/demo' },
  'codexhost',
)
function setup() {
  const provider = {
    listFileTree: vi.fn(async () => ({
      success: true,
      tree: {
        id: 'root',
        modifiedByAgent: false,
        name: 'demo',
        path: ref.path,
        type: 'directory' as const,
        children: ['README.md', '.env', 'private.key'].map((name) => ({
          id: name,
          modifiedByAgent: false,
          name,
          type: 'file' as const,
          path: ref.path + '/' + name,
        })),
      },
    })),
    readFile: vi.fn(async () => ({
      success: true,
      file: {
        path: ref.path + '/README.md',
        content: 'Tide station\npassword=example-secret',
        complete: true,
        totalLines: 2,
      },
    })),
  }
  const view: CodexHostSessionView = {
    session: {
      id: 'session',
      workspacePath: '/isolated',
      machineId: 'mac',
      title: 'test',
      harness: 'codex',
      createdAt: 0,
      updatedAt: 0,
    },
    epoch: 'e',
    link: 'online',
    interactions: [],
    turns: [
      {
        id: 'target',
        state: 'completed',
        items: [{ kind: 'assistant', id: 'a', text: '{"summary":"潮位观测"}' }],
      },
      { id: 'other', state: 'completed', items: [] },
    ],
  }
  const sessions = {
    startReview: vi.fn(async (_input: { machineId: string; text: string }) => ({
      sessionId: 'session',
      turnId: 'target',
    })),
    readSession: vi.fn(async () => view),
    interrupt: vi.fn(async () => {}),
  }
  return {
    provider,
    view,
    sessions,
    generate: vi.fn(async () => '{"summary":"观测站"}'),
    controller: new AbortController(),
  }
}
function draftRemoteHome(
  target: typeof ref,
  signal: AbortSignal,
  provider: ReturnType<typeof setup>['provider'],
  sessions: ReturnType<typeof setup>['sessions'],
  generate: ReturnType<typeof setup>['generate'],
) {
  const source = new RemoteProjectFiles(
    target,
    {
      ...provider,
      getStatus: async () => {
        throw Error('unexpected probe')
      },
    },
    () => undefined,
    () => {},
  )
  return draft(target, signal, source, sessions, generate)
}
it('does not send incomplete evidence to a model', async () => {
  const { provider, controller, sessions, generate } = setup()
  const result = await provider.readFile()
  result.file.complete = false
  provider.readFile.mockResolvedValue(result)
  await expect(
    draftRemoteHome(ref, controller.signal, provider, sessions, generate),
  ).rejects.toThrow('未读完')
  expect(sessions.startReview).not.toHaveBeenCalled()
  expect(generate).not.toHaveBeenCalled()
})
it('uses the same Host read-only review and a filtered remote README without a local model fallback', async () => {
  const { provider, sessions, generate, controller } = setup()
  const result = await draftRemoteHome(ref, controller.signal, provider, sessions, generate)
  expect(result).toContain('潮位观测')
  expect(provider.readFile).toHaveBeenCalledWith({ ref, path: '/remote/demo/README.md' })
  const prompt = sessions.startReview.mock.calls[0]![0]
  expect(sessions.startReview).toHaveBeenCalledWith(prompt, controller.signal)
  expect(prompt.machineId).toBe('mac')
  expect(prompt.text).toContain('Tide station')
  expect(prompt.text).not.toMatch(/example-secret|private\.key|\.env/)
  expect(generate).not.toHaveBeenCalled()
})
it('removes credentials even when the README excerpt ends before the URL host', async () => {
  const { provider, sessions, generate, controller } = setup()
  const file = await provider.readFile()
  file.file.content = ' '.repeat(11980) + 'https://hidden:password@example.com'
  provider.readFile.mockResolvedValue(file)
  await draftRemoteHome(ref, controller.signal, provider, sessions, generate)
  expect(sessions.startReview.mock.calls[0]![0].text).not.toContain('hidden')
})
it('interrupts only the original review turn on cancellation', async () => {
  const { provider, sessions, view, generate, controller } = setup()
  sessions.readSession.mockImplementation(async () => {
    controller.abort()
    return { ...view, activeTurnId: 'target', turns: [] }
  })
  await expect(
    draftRemoteHome(ref, controller.signal, provider, sessions, generate),
  ).rejects.toThrow()
  expect(sessions.interrupt).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 'session', turnId: 'target', epoch: 'e' }),
  )
})
it('uses the text-only model for CCLink, never starts a writable remote agent to draft', async () => {
  const { provider, sessions, generate, controller } = setup()
  const result = await draftRemoteHome(
    { ...ref, transport: 'cclink' },
    controller.signal,
    provider,
    sessions,
    generate,
  )
  expect(result).toContain('观测站')
  expect(sessions.startReview).not.toHaveBeenCalled()
})

it.each(['original', 'machine', 'session', 'turn', 'epoch', 'removed'])(
  'checks the %s before interrupting a review cancelled during start',
  async (scenario) => {
    const { provider, sessions, view, generate, controller } = setup()
    sessions.startReview.mockImplementation(async () => {
      controller.abort()
      return { sessionId: 'session', turnId: 'target' }
    })
    sessions.readSession.mockResolvedValue({
      ...view,
      session: {
        ...view.session,
        machineId: scenario === 'machine' ? 'other' : 'mac',
        id: scenario === 'session' ? 'other' : 'session',
      },
      removed: scenario === 'removed',
      epoch: scenario === 'epoch' ? undefined : 'e',
      activeTurnId: scenario === 'turn' ? 'other' : 'target',
      turns: [],
    })
    await expect(
      draftRemoteHome(ref, controller.signal, provider, sessions, generate),
    ).rejects.toThrow()
    if (scenario !== 'original') return expect(sessions.interrupt).not.toHaveBeenCalled()
    expect(sessions.interrupt).toHaveBeenCalledExactlyOnceWith({
      ref: { ...ref, path: '/isolated', workspaceId: '/isolated' },
      sessionId: 'session',
      turnId: 'target',
      epoch: 'e',
    })
  },
)

it('does not poll a stale project after start when there is no cancellation to clean up', async () => {
  const { provider, sessions, generate, controller } = setup()
  const target = { ...ref }
  sessions.startReview.mockImplementation(async () => {
    target.workspaceId = 'changed'
    return { sessionId: 'session', turnId: 'target' }
  })
  await expect(
    draftRemoteHome(target, controller.signal, provider, sessions, generate),
  ).rejects.toMatchObject({ code: 'stale' })
  expect(sessions.readSession).not.toHaveBeenCalled()
  expect(sessions.interrupt).not.toHaveBeenCalled()
})
