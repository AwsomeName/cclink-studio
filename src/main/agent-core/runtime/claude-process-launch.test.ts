import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import {
  buildOwnLoginClaudeEnvironment,
  withClaudeProbeEnvironment,
} from './claude-process-environment'
import {
  claudeProcessCommand,
  macCredentialDenyRules,
  macCredentialPaths,
  spawnOwnLoginClaudeProcess,
  spawnClaudeProcess,
} from './claude-process-launch'

const execFileAsync = promisify(execFile)

it('keeps the macOS SecurityServer reachable so child HTTPS trust evaluation works', () => {
  expect(macCredentialDenyRules([]).join('\n')).not.toContain('com.apple.SecurityServer')
})

it('protects Claude desktop Application Support and ~/.claude directories in macCredentialPaths', () => {
  const paths = macCredentialPaths({ HOME: '/tmp/studio-test-home' })
  expect(paths).toContain('/tmp/studio-test-home/Library/Application Support/Claude')
  expect(paths).toContain('/tmp/studio-test-home/.claude')
  expect(paths).toContain('/tmp/studio-test-home/.claude.json')
  expect(paths).toContain('/tmp/studio-test-home/Library/Keychains')
  expect(paths).toContain('/Library/Keychains')
})

it.skipIf(process.platform !== 'darwin')(
  'denies reading ~/Library/Application Support/Claude inside the studio sandbox-exec profile',
  async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), 'cclink-claude-desktop-isolation-'))
    try {
      const desktopDir = join(fakeHome, 'Library', 'Application Support', 'Claude')
      const secretFile = join(desktopDir, 'config.json')
      await mkdir(desktopDir, { recursive: true })
      await writeFile(secretFile, '{"desktopSecret":true}', 'utf8')

      const launch = claudeProcessCommand('/bin/cat', [secretFile], { HOME: fakeHome })
      expect(launch.command).toBe('/usr/bin/sandbox-exec')
      await expect(
        execFileAsync(launch.command, launch.args, {
          env: { HOME: fakeHome, PATH: '/usr/bin:/bin' },
        }),
      ).rejects.toThrow()
    } finally {
      await rm(fakeHome, { recursive: true, force: true })
    }
  },
)

it.skipIf(process.platform !== 'darwin' || process.env.CCLINK_TEST_OWNER_SANDBOX !== '1')(
  'initializes the real Claude SDK subprocess with the credential guard enabled',
  async () => {
    const sdkPath = process.env.CCLINK_CLAUDE_SDK_PATH
    const executable = process.env.CCLINK_CLAUDE_EXECUTABLE_PATH
    if (!sdkPath || !executable) {
      throw new Error('CCLINK_CLAUDE_SDK_PATH and CCLINK_CLAUDE_EXECUTABLE_PATH are required')
    }
    const { query } = (await import(pathToFileURL(sdkPath).href)) as {
      query: (input: { prompt: unknown; options: Record<string, unknown> }) => {
        initializationResult: () => Promise<{ commands: unknown }>
        close: () => void
      }
    }
    await withClaudeProbeEnvironment(async (env) => {
      const input = new PassThrough({ objectMode: true })
      const runtime = query({
        prompt: input,
        options: {
          pathToClaudeCodeExecutable: executable,
          spawnClaudeCodeProcess: spawnClaudeProcess,
          cwd: env.CLAUDE_CONFIG_DIR,
          env: { ...env, HOME: env.CLAUDE_CONFIG_DIR, ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' },
          settingSources: [],
          tools: [],
          persistSession: false,
        },
      })
      try {
        expect((await runtime.initializationResult()).commands).toBeInstanceOf(Array)
      } finally {
        input.end()
        runtime.close()
      }
    })
  },
  15_000,
)

it('launches the own-login CLI directly with the inherited user environment', async () => {
  const env = buildOwnLoginClaudeEnvironment({
    HOME: '/user',
    PATH: '/bin',
    CCLINK_TOKEN: 'private',
    ELECTRON_RUN_AS_NODE: '1',
    CLAUDECODE: '1',
  })
  expect(env).toEqual({ HOME: '/user', PATH: '/bin', CLAUDE_AGENT_SDK_CLIENT_APP: 'cclink-studio' })
  const child = spawnOwnLoginClaudeProcess({
    command: process.execPath,
    args: ['-e', ''],
    env,
    signal: new AbortController().signal,
  }) as import('node:child_process').ChildProcess
  expect(child.spawnfile).toBe(process.execPath)
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(Error(String(code)))))
  })
})
