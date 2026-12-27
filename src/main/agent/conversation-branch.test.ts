import { createRequire } from 'node:module'
import { ClaudeSdkManager } from '../runtime-components/claude-sdk-manager'
import { ClaudeSdkBridge } from '../agent-core/runtime/claude-sdk-bridge'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { forkNativeConversation } from './conversation-branch'
import type { TrustedAgentSessionRecord } from './agent-runtime-state-store'

const source: TrustedAgentSessionRecord = {
  conversationId: 'agent-default',
  workspaceKey: '/demo',
  sessionId: randomUUID(),
  compatibilityFingerprint: 'a'.repeat(64),
  runtimeBindingKey: 'codex',
  updatedAt: 1,
  branchPoints: [
    { runId: 'r1', nativeId: randomUUID() },
    { runId: 'r2', nativeId: randomUUID() },
  ],
}
it('rejects missing or ineligible boundaries before touching a runtime', async () => {
  await expect(forkNativeConversation(source, 'unknown', '', '/tree')).rejects.toThrow()
  for (const change of [{ runtimeBindingKey: 'acp:opencode' }, { workspaceKey: null }]) {
    await expect(
      forkNativeConversation({ ...source, ...change }, 'r1', '', '/tree'),
    ).rejects.toThrow()
  }
})

it('routes claude-code and claude-local forks through ClaudeTransport with isolated configDir', async () => {
  const forkSession = vi.fn(async (input) => ({
    sessionId: 'forked-' + input.sessionId,
    points: input.points,
  }))
  const transport = {
    startQuery: vi.fn(),
    forkSession,
  }
  const studioRecord = { ...source, runtimeBindingKey: 'claude-code' }
  const studioFork = await forkNativeConversation(
    studioRecord,
    'r1',
    '/tmp/studio-claude-api',
    '/tree',
    transport,
  )
  expect(studioFork.sessionId).toBe('forked-' + source.sessionId)
  expect(forkSession).toHaveBeenCalledWith({
    sessionId: source.sessionId,
    dir: '/tree',
    points: [source.branchPoints![0]],
    configDir: '/tmp/studio-claude-api',
  })

  vi.stubEnv('CLAUDE_CONFIG_DIR', '/tmp/user-own-claude')
  try {
    const localRecord = { ...source, runtimeBindingKey: 'claude-local' }
    await forkNativeConversation(localRecord, 'r2', '/tmp/studio-claude-api', '/tree', transport)
    expect(forkSession).toHaveBeenLastCalledWith({
      sessionId: source.sessionId,
      dir: '/tree',
      points: source.branchPoints,
      configDir: '/tmp/user-own-claude',
    })
  } finally {
    vi.unstubAllEnvs()
  }
})

// Vitest has no Studio bootstrap. Run the production worker against the
// catalog-pinned, integrity-checked SDK in this test's disposable directory.
async function nativeClaude(home: string) {
  const sdk = new ClaudeSdkManager(join(home, 'components'))
  const installed = await sdk.install()
  if (!installed.success) throw Error(installed.error)
  const workerScriptPath = join(home, 'claude-sdk-worker.cjs')
  const tools = createRequire(join(process.cwd(), 'package.json'))
  createRequire(tools.resolve('vite'))('esbuild').buildSync({
    entryPoints: [join(process.cwd(), 'src/main/agent-core/runtime/claude-sdk-worker.ts')],
    outfile: workerScriptPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
  })
  return new ClaudeSdkBridge({
    workerScriptPath,
    resolveSdkEntryPath: async () => (await sdk.resolve()).entryPath,
  })
}

// Empty, disposable CLI profiles. Never send a turn or load any user session.
it.skipIf(!process.env.CCLINK_BRANCH_NATIVE).each(['codex', 'claude-code', 'claude-local'])(
  'fork and re-fork through the first reply · %s',
  async (runtimeBindingKey) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'studio-fork-')))
    try {
      const cwd = join(home, 'workspace')
      await mkdir(cwd)
      await mkdir(join(home, 'project'))
      vi.stubEnv('CODEX_HOME', home)
      vi.stubEnv('CLAUDE_CONFIG_DIR', home)
      const sessionId = source.sessionId
      const timestamp = '2026-11-16T00:00:00Z'
      const rows: unknown[] = []
      const codex = runtimeBindingKey === 'codex'
      const dir = codex
        ? join(home, 'sessions', '2026', '11', '16')
        : join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
      await mkdir(dir, { recursive: true })
      if (codex)
        rows.push({
          timestamp,
          type: 'session_meta',
          payload: {
            id: sessionId,
            timestamp,
            cwd,
            originator: 'cclink_studio',
            cli_version: '0.169.0',
            source: 'cli',
            model_provider: 'openai',
            base_instructions: { text: '' },
          },
        })
      let parentUuid: string | null = null
      for (const { runId, nativeId } of source.branchPoints!) {
        const turn_id = nativeId
        if (codex)
          rows.push({ timestamp, type: 'event_msg', payload: { type: 'task_started', turn_id } })
        for (const role of ['user', 'assistant']) {
          const text = role + runId
          if (codex) {
            rows.push({
              timestamp,
              type: 'response_item',
              payload: {
                type: 'message',
                role,
                content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
              },
            })
            rows.push({
              timestamp,
              type: 'event_msg',
              payload:
                role === 'user'
                  ? {
                      type: 'user_message',
                      message: text,
                      images: [],
                      local_images: [],
                      text_elements: [],
                    }
                  : { type: 'agent_message', message: text },
            })
          } else {
            const uuid = role === 'assistant' ? nativeId : randomUUID()
            rows.push({
              uuid,
              parentUuid,
              cwd,
              sessionId,
              timestamp,
              type: role,
              isSidechain: false,
              message: { role, content: [{ type: 'text', text }] },
            })
            parentUuid = uuid
          }
        }
        if (codex)
          rows.push({
            timestamp,
            type: 'event_msg',
            payload: { type: 'task_complete', turn_id, last_agent_message: 'assistant' + runId },
          })
      }
      await writeFile(
        join(dir, (codex ? 'rollout-2026-11-16T00-00-00-' : '') + sessionId + '.jsonl'),
        rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      )
      const transport = codex ? undefined : await nativeClaude(home)
      const original = { ...source, workspaceKey: join(home, 'project'), runtimeBindingKey }
      const fork = await forkNativeConversation(original, 'r1', home, cwd, transport)
      expect(fork.sessionId).not.toBe(sessionId)
      expect(fork.points.map((p) => p.runId)).toEqual(['r1'])
      const child = await forkNativeConversation(
        { ...original, sessionId: fork.sessionId, branchPoints: fork.points },
        'r1',
        home,
        cwd,
        transport,
      )
      expect(child.sessionId).not.toBe(fork.sessionId)
      expect(
        (await forkNativeConversation(original, 'r2', home, cwd, transport)).points,
      ).toHaveLength(2)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true, maxRetries: 3 })
    }
  },
  45000,
)
