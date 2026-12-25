import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bindSpaceSource } from '../tools/space-source-protection'
import {
  buildForkWorkerEnv,
  buildWorkerProcessEnv,
  ClaudeSdkBridge,
  resolveDefaultWorkerScriptPath,
} from './claude-sdk-bridge'
import type { ClaudeSdkMessage } from './claude-transport-types'

let tempRoot = ''
let workerBundlePath = ''
let fixtureSdkPath = ''

async function waitForPidDead(pid: number, timeoutMs = 4_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'cclink-claude-worker-test-'))
  workerBundlePath = join(tempRoot, 'claude-sdk-worker.cjs')
  fixtureSdkPath = join(tempRoot, 'sdk.mjs')

  const tools = createRequire(resolve(process.cwd(), 'package.json'))
  const esbuild = createRequire(tools.resolve('vite'))('esbuild')
  esbuild.buildSync({
    entryPoints: [resolve(process.cwd(), 'src/main/agent-core/runtime/claude-sdk-worker.ts')],
    outfile: workerBundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
  })

  // Fixture SDK module loaded dynamically by the real isolated worker child process.
  await writeFile(
    fixtureSdkPath,
    `
export function query({ prompt, options }) {
  let closed = false
  let spawnedChild = null
  const mode = options.settings?.testMode ?? 'normal'

  async function* run() {
    if (mode === 'spawn-sleeper') {
      spawnedChild = options.spawnClaudeCodeProcess({
        command: options.pathToClaudeCodeExecutable,
        args: ['-e', 'setInterval(() => {}, 60000)'],
        cwd: options.cwd,
        env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
        signal: options.abortController.signal,
      })
      yield {
        type: 'system',
        subtype: 'init',
        workerSawRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
        childPid: spawnedChild.pid ?? null,
      }
      while (!closed && !options.abortController.signal.aborted) {
        await new Promise((r) => setTimeout(r, 30))
      }
      return
    }

    if (mode === 'spawn-write-probe') {
      const targetProtected = options.settings.protectedTarget
      const targetNormal = options.settings.normalTarget
      const child = options.spawnClaudeCodeProcess({
        command: options.pathToClaudeCodeExecutable,
        args: [
          '-e',
          \`const fs = require('node:fs');
           let protectedBlocked = false;
           try { fs.writeFileSync(process.argv[1], 'tampered'); } catch { protectedBlocked = true; }
           fs.writeFileSync(process.argv[2], 'ok');
           process.stdout.write(JSON.stringify({ protectedBlocked }));\`,
          targetProtected,
          targetNormal,
        ],
        cwd: options.cwd,
        env: options.env,
        signal: options.abortController.signal,
      })
      let out = ''
      child.stdout.on('data', (d) => { out += String(d) })
      const code = await new Promise((resolveExit, rejectExit) => {
        child.once('exit', (c) => resolveExit(c))
        child.once('error', rejectExit)
      })
      yield { type: 'result', exitCode: code, probe: JSON.parse(out || '{}') }
      return
    }

    if (mode === 'echo-env') {
      yield {
        type: 'system',
        subtype: 'env_check',
        workerPid: process.pid,
        workerRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
        workerAnthropicKey: process.env.ANTHROPIC_API_KEY ?? null,
        workerConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null,
        passedExecutable: options.pathToClaudeCodeExecutable,
        passedEnvRunAsNode: options.env?.ELECTRON_RUN_AS_NODE ?? null,
      }
      return
    }

    yield { type: 'system', subtype: 'init', session_id: 'sess-worker-1' }

    const hookDecision = options.hooks?.PreToolUse?.[0]?.hooks?.[0]
      ? await options.hooks.PreToolUse[0].hooks[0](
          { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { path: 'a.txt' }, tool_use_id: 'tu-1' },
          'tu-1',
        )
      : null
    const permDecision = options.canUseTool
      ? await options.canUseTool('Bash', { command: 'ls' }, { toolUseID: 'tu-2', decisionReason: 'needs-check' })
      : null
    yield { type: 'assistant', hookDecision, permDecision }

    const received = []
    for await (const msg of prompt) {
      received.push(msg)
      if (received.length >= 2) break
    }
    yield { type: 'result', subtype: 'success', is_error: false, receivedCount: received.length, received }
  }

  const iterator = run()
  return {
    [Symbol.asyncIterator]: () => iterator,
    close() {
      closed = true
    },
    async getContextUsage() {
      return { totalTokens: 1234, maxTokens: 200000 }
    },
    async supportedCommands() {
      return [{ name: 'compact', description: 'Compact context', argumentHint: '' }]
    },
    async initializationResult() {
      return { commands: ['compact'] }
    },
    async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() {
      return { subscription_type: 'pro', rate_limits_available: true }
    },
  }
}

const sessions = new Map([
  [
    'src-1',
    [
      { uuid: 'u1', type: 'user', message: { role: 'user', content: 'hi' } },
      { uuid: 'a1', type: 'assistant', message: { role: 'assistant', content: 'hello' } },
      { uuid: 'u2', type: 'user', message: { role: 'user', content: 'next' } },
      { uuid: 'a2', type: 'assistant', message: { role: 'assistant', content: 'second' } },
    ],
  ],
])

export async function getSessionMessages(sessionId) {
  return sessions.get(sessionId) ?? []
}

export async function forkSession(sessionId, { upToMessageId }) {
  if (upToMessageId === 'bad-mismatch') {
    sessions.set('fork-bad', [{ uuid: 'x1', type: 'user', message: { role: 'user', content: 'mutated' } }])
    return { sessionId: 'fork-bad' }
  }
  const src = sessions.get(sessionId) ?? []
  const idx = src.findIndex((m) => m.uuid === upToMessageId)
  const forked = src.slice(0, idx + 1).map((m, i) => ({
    ...m,
    uuid: 'fork-' + i + '-' + (process.env.CLAUDE_CONFIG_DIR || 'none'),
  }))
  sessions.set('fork-ok', forked)
  return { sessionId: 'fork-ok' }
}
`,
    'utf8',
  )
})

afterAll(async () => {
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

function createBridge(): ClaudeSdkBridge {
  return new ClaudeSdkBridge({
    resolveSdkEntryPath: async () => fixtureSdkPath,
    workerScriptPath: workerBundlePath,
    execPath: process.execPath,
    runAsNode: true,
  })
}

describe('ClaudeSdkBridge + isolated claude-sdk-worker', () => {
  it('isolates studio-api-key worker environment from host credentials and CCLink vars', () => {
    const studioEnv = buildWorkerProcessEnv(
      'studio-api-key',
      { CLAUDE_CONFIG_DIR: '/tmp/studio-claude-api' },
      true,
      {
        PATH: '/usr/bin',
        HOME: '/Users/test',
        ANTHROPIC_API_KEY: 'sk-host-leak',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-leak',
        CCLINK_TOKEN: 'cclink-leak',
      },
    )
    expect(studioEnv.ANTHROPIC_API_KEY).toBeUndefined()
    expect(studioEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(studioEnv.CCLINK_TOKEN).toBeUndefined()
    expect(studioEnv.CLAUDE_CONFIG_DIR).toBe('/tmp/studio-claude-api')
    expect(studioEnv.ELECTRON_RUN_AS_NODE).toBe('1')

    const ownEnv = buildWorkerProcessEnv('own-login', {}, true, {
      PATH: '/usr/bin',
      HOME: '/Users/test',
      CCLINK_TOKEN: 'cclink-leak',
      CLAUDECODE: '1',
      USER: 'test',
    })
    expect(ownEnv.CCLINK_TOKEN).toBeUndefined()
    expect(ownEnv.CLAUDECODE).toBeUndefined()
    expect(ownEnv.USER).toBe('test')
    expect(ownEnv.ELECTRON_RUN_AS_NODE).toBe('1')

    const forkEnv = buildForkWorkerEnv('/tmp/profile-a', true, {
      HOME: '/Users/test',
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'sk-host-leak',
    })
    expect(forkEnv.CLAUDE_CONFIG_DIR).toBe('/tmp/profile-a')
    expect(forkEnv.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('rejects missing or relative executablePath without spawning', async () => {
    const bridge = createBridge()
    await expect(
      bridge.startQuery({
        lane: 'studio-api-key',
        executablePath: 'claude',
        cwd: tmpdir(),
        env: {},
      }),
    ).rejects.toThrow('显式绝对路径')
  })

  it('resolves default worker script path from both out/main and out/main/chunks', () => {
    expect(resolveDefaultWorkerScriptPath('/app/out/main')).toBe(
      '/app/out/main/claude-sdk-worker.js',
    )
    expect(resolveDefaultWorkerScriptPath('/app/out/main/chunks')).toBe(
      '/app/out/main/claude-sdk-worker.js',
    )
  })

  it('clears ELECTRON_RUN_AS_NODE inside the worker, keeps studio-api-key env clean, and exits without leaking worker', async () => {
    const bridge = createBridge()
    const active = await bridge.startQuery({
      lane: 'studio-api-key',
      executablePath: process.execPath,
      cwd: tmpdir(),
      env: { CLAUDE_CONFIG_DIR: '/tmp/studio-isolated', ELECTRON_RUN_AS_NODE: '1' },
      settings: { testMode: 'echo-env' },
    })
    const events: ClaudeSdkMessage[] = []
    for await (const event of active) events.push(event)

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'system',
      subtype: 'env_check',
      workerRunAsNode: null,
      workerAnthropicKey: null,
      workerConfigDir: '/tmp/studio-isolated',
      passedExecutable: process.execPath,
      passedEnvRunAsNode: null,
    })
    // Caller did NOT call active.close(); worker must still exit cleanly without leaking.
    const workerPid = events[0].workerPid as number
    expect(workerPid).toBeGreaterThan(0)
    expect(await waitForPidDead(workerPid)).toBe(true)
  })

  it('supports bidirectional PreToolUse/canUseTool callbacks, supplement input, and control RPCs', async () => {
    const bridge = createBridge()
    const active = await bridge.startQuery(
      {
        lane: 'own-login',
        executablePath: process.execPath,
        cwd: tmpdir(),
        env: { HOME: tmpdir(), PATH: process.env.PATH },
        hasPreToolUseHook: true,
        hasCanUseTool: true,
      },
      {
        onPreToolUse: async (input) => ({
          continue: true,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            updatedInput: { ...(input.tool_input as Record<string, unknown>), normalized: true },
          },
        }),
        onCanUseTool: async (_toolName, _input, options) => ({
          behavior: 'deny',
          message: 'blocked by studio gate',
          toolUseID: options.toolUseID,
        }),
      },
    )

    expect(await active.supportedCommands()).toEqual([
      { name: 'compact', description: 'Compact context', argumentHint: '' },
    ])
    expect(await active.getContextUsage()).toEqual({ totalTokens: 1234, maxTokens: 200000 })
    expect(await active.getUsage()).toEqual({
      supported: true,
      usage: { subscription_type: 'pro', rate_limits_available: true },
    })

    active.pushUserMessage({
      type: 'user',
      message: { role: 'user', content: 'first turn' },
      parent_tool_use_id: null,
    })
    active.pushUserMessage({
      type: 'user',
      uuid: '11111111-1111-4111-8111-111111111111',
      priority: 'next',
      message: { role: 'user', content: 'supplement turn' },
      parent_tool_use_id: null,
    })
    active.closeInput()

    const events: ClaudeSdkMessage[] = []
    for await (const event of active) events.push(event)

    expect(events[0]).toMatchObject({
      type: 'system',
      subtype: 'init',
      session_id: 'sess-worker-1',
    })
    expect(events[1]).toMatchObject({
      type: 'assistant',
      hookDecision: {
        continue: true,
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { path: 'a.txt', normalized: true },
        },
      },
      permDecision: {
        behavior: 'deny',
        message: 'blocked by studio gate',
        toolUseID: 'tu-2',
      },
    })
    expect(events[2]).toMatchObject({
      type: 'result',
      subtype: 'success',
      receivedCount: 2,
    })
  })

  it('forks sessions inside an isolated worker with explicit CLAUDE_CONFIG_DIR and verifies boundaries', async () => {
    const bridge = createBridge()
    const forked = await bridge.forkSession({
      sessionId: 'src-1',
      dir: '/tmp/workspace',
      configDir: '/tmp/studio-profile-42',
      points: [{ runId: 'r1', nativeId: 'a1' }],
    })
    expect(forked.sessionId).toBe('fork-ok')
    expect(forked.points).toEqual([{ runId: 'r1', nativeId: 'fork-1-/tmp/studio-profile-42' }])

    await expect(
      bridge.forkSession({
        sessionId: 'src-1',
        dir: '/tmp/workspace',
        configDir: '/tmp/studio-profile-42',
        points: [{ runId: 'r1', nativeId: 'missing-id' }],
      }),
    ).rejects.toThrow('无法定位 Claude 分支轮次')
  })

  it('terminates spawned child processes on forceKill without leaving orphans', async () => {
    const bridge = createBridge()
    const active = await bridge.startQuery({
      lane: 'own-login',
      executablePath: process.execPath,
      cwd: tmpdir(),
      env: { HOME: tmpdir(), PATH: process.env.PATH },
      settings: { testMode: 'spawn-sleeper' },
    })

    const iterator = active[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.done).toBe(false)
    const childPid = first.value.childPid as number
    expect(typeof childPid).toBe('number')
    expect(childPid).toBeGreaterThan(0)
    expect(active.pid).toBe(childPid)

    active.forceKill()
    expect(await waitForPidDead(childPid)).toBe(true)
  })

  it.skipIf(process.platform !== 'darwin')(
    'forwards main-process space-source Seatbelt deny rules into the worker without nested sandbox failure',
    async () => {
      const spaceRoot = await mkdtemp(join(tmpdir(), 'cclink-worker-space-guard-'))
      const appDir = join(spaceRoot, '应用')
      await mkdir(appDir, { recursive: true })
      const unbind = bindSpaceSource(() => spaceRoot)
      try {
        const bridge = createBridge()
        for (const lane of ['studio-api-key', 'own-login'] as const) {
          const protectedTarget = join(appDir, `${lane}-tamper.txt`)
          const normalTarget = join(spaceRoot, `${lane}-ok.txt`)
          const active = await bridge.startQuery({
            lane,
            executablePath: process.execPath,
            cwd: spaceRoot,
            env: { HOME: spaceRoot, PATH: process.env.PATH },
            settings: {
              testMode: 'spawn-write-probe',
              protectedTarget,
              normalTarget,
            },
          })
          const events: ClaudeSdkMessage[] = []
          for await (const event of active) events.push(event)
          expect(events).toHaveLength(1)
          expect(events[0]).toMatchObject({
            type: 'result',
            exitCode: 0,
            probe: { protectedBlocked: true },
          })
          await expect(readFile(protectedTarget, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
          expect(await readFile(normalTarget, 'utf8')).toBe('ok')
        }
      } finally {
        unbind()
        await rm(spaceRoot, { recursive: true, force: true })
      }
    },
  )
})
