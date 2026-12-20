import { expect, it, vi } from 'vitest'
import { draftRemoteHome } from './remote-home-draft'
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
