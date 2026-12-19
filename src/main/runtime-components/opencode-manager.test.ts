import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as installer from './opencode-install'
import { OpenCodeManager } from './opencode-manager'
import { activeRelease, installOpenCode, releases } from './opencode-install'
import { openCodeEnvironment, openCodeSession } from '../agent-core/backends/opencode-acp'
import { OPEN_CODE_KEY, openCodeActionSchema } from '../../shared/opencode'
import { handoffOrderSchema, handoffKinds } from '../../shared/agent-handoff'
import { OPEN_CODE_BINDING, normalizeAgentRuntimeBinding } from '../../shared/agent-runtime'
import type { SetCredentialInput } from '../../shared/ipc/credentials'

afterEach(() => vi.unstubAllGlobals())
function fixture(root: string) {
  let record: Record<string, string> | null = null
  const status = {
    status: 'ready' as const,
    filePath: '',
    configuredCount: 0,
    legacyEncryptedFiles: [],
  }
  const credentials = {
    resolveCredential: (id: string) => (id === OPEN_CODE_KEY ? record : null),
    setCredential: vi.fn(async (input: SetCredentialInput) => {
      record = input.fields
      return status
    }),
    removeCredential: vi.fn(async () => {
      record = null
      return status
    }),
  }
  return { manager: new OpenCodeManager(root, credentials), credentials }
}
const models = () => Response.json({ data: [{ id: 'gpt-5.4' }, { id: 'tts-1' }] })
describe('OpenCode', () => {
  it('keeps the fixed profile out of automatic handoff and arbitrary installation requests', () => {
    expect(normalizeAgentRuntimeBinding(OPEN_CODE_BINDING)).toEqual(OPEN_CODE_BINDING)
    expect(handoffOrderSchema.safeParse([...handoffKinds.slice(0, 3), 'opencode']).success).toBe(
      false,
    )
    expect(
      openCodeActionSchema.safeParse({ action: 'install', url: 'https://example.com' }).success,
    ).toBe(false)
    expect(openCodeActionSchema.safeParse({ action: 'verify', key: 'test\r\nvalue' }).success).toBe(
      false,
    )
  })
  it('uses a private CLI environment and denies all non-Studio tools', () => {
    const env = openCodeEnvironment('/tmp/test', 'gpt-5.4', 'http://127.0.0.1:1/v1', 'ephemeral')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('true')
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!).permission).toEqual({
      '*': 'deny',
      'studio_*': 'allow',
    })
  })
  it('discards consent returned after cancellation and asks again next time', async () => {
    const root = await mkdtemp(join(tmpdir(), 'opencode-test-'))
    const active = vi.spyOn(installer, 'activeRelease').mockResolvedValue(installer.macReleases[0])
    const verify = vi.spyOn(installer, 'verifyBinary').mockResolvedValue(undefined)
    try {
      const { manager } = fixture(root)
      vi.stubGlobal('fetch', async () => models())
      await manager.action({ action: 'verify', key: 'fixture-key' })
      const controller = new AbortController()
      const confirm = vi
        .fn(async () => true)
        .mockImplementationOnce(async () => {
          controller.abort()
          return true
        })
      await expect(
        manager.acquire('test', 'workspace', confirm, undefined, controller.signal),
      ).rejects.toThrow()
      const lease = await manager.acquire('test', 'workspace', confirm)
      lease.release()
      expect(confirm).toHaveBeenCalledTimes(2)
      expect((await manager.action({ action: 'status' })).active).toBe(false)
    } finally {
      active.mockRestore()
      verify.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('can save before installing, keeps the original on failure, does not echo it and can remove it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'opencode-test-'))
    try {
      const { manager, credentials } = fixture(root)
      const request = vi
        .fn()
        .mockResolvedValueOnce(models())
        .mockResolvedValueOnce(new Response('', { status: 401 }))
      vi.stubGlobal('fetch', request)
      const result = await manager.action({ action: 'verify', key: 'fixture-only' })
      expect(result).toMatchObject({ configured: true, models: ['gpt-5.4'] })
      expect(JSON.stringify(result)).not.toContain('fixture-only')
      expect(request).toHaveBeenCalledWith(
        'https://api.openai.com/v1/models',
        expect.objectContaining({ redirect: 'error' }),
      )
      await expect(manager.action({ action: 'verify', key: 'bad' })).rejects.toThrow(/拒绝/)
      expect(credentials.setCredential).toHaveBeenCalledTimes(1)
      await manager.action({ action: 'select', model: 'gpt-5.4', effort: 'high' })
      expect(await readFile(join(root, 'preferences.json'), 'utf8')).not.toContain('fixture-only')
      expect(await manager.action({ action: 'remove' })).toMatchObject({ configured: false })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

const archives = process.env.STUDIO_OPENCODE_FIXTURES
it.skipIf(!archives || !releases.length)(
  'installs both signed releases, rejects corruption and resumes the original ACP session after upgrade',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'opencode-upgrade-'))
    const { manager, credentials } = fixture(root)
    let broken = false
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'https://api.openai.com/v1/models') return models()
      const entry = releases.find((r) => url.includes('/v' + r.version + '/'))!
      const data = await readFile(join(archives!, entry.version + '.zip'))
      if (broken) data[32] ^= 1
      return new Response(data)
    })
    try {
      const signal = new AbortController().signal
      await installOpenCode(root, releases[1], signal, () => {})
      await manager.action({ action: 'verify', key: 'fixture' })
      const confirm = vi.fn(async () => true)
      const acquire = () => manager.acquire('agent-default', 'project', confirm)
      const first = await acquire()
      const session = await openCodeSession(first, signal)
      const previous = session.sessionId
      await session.close()
      await expect(manager.action({ action: 'remove' })).rejects.toThrow(/任务结束/)
      first.release()
      broken = true
      await expect(installOpenCode(root, releases[0], signal, () => {})).rejects.toThrow(/校验失败/)
      expect((await activeRelease(root))?.version).toBe(releases[1].version)
      broken = false
      await manager.action({ action: 'install' })
      await vi.waitFor(
        async () => expect((await manager.action({ action: 'status' })).phase).toBeUndefined(),
        { timeout: 120000 },
      )
      const afterRestart = new OpenCodeManager(root, credentials)
      const next = await afterRestart.acquire('agent-default', 'project', confirm)
      expect(next.version).toBe(releases[0].version)
      expect(confirm).toHaveBeenCalledTimes(2)
      const resumed = await openCodeSession(next, signal, {
        url: 'http://127.0.0.1:1/v1',
        mcp: 'http://127.0.0.1:1/mcp',
        previous,
        token: 'probe',
        update: () => {},
      })
      expect(resumed.sessionId).toBe(previous)
      await resumed.close()
      next.release()
    } finally {
      manager.dispose()
      await rm(root, { recursive: true, force: true })
    }
  },
  240000,
)
