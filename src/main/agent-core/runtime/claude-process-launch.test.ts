import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { withClaudeProbeEnvironment } from './claude-process-environment'
import { macCredentialDenyRules, spawnClaudeProcess } from './claude-process-launch'

it('denies lookup of the macOS SecurityServer in the shared child credential policy', () => {
  expect(macCredentialDenyRules([])).toContain(
    '(deny mach-lookup (global-name "com.apple.SecurityServer"))',
  )
})

it.skipIf(process.platform !== 'darwin' || process.env.CCLINK_TEST_OWNER_SANDBOX !== '1')(
  'initializes the real Claude SDK subprocess with the credential guard enabled',
  async () => {
    const require = createRequire(import.meta.url)
    const sdkRequire = createRequire(require.resolve('@anthropic-ai/claude-agent-sdk'))
    const executable = sdkRequire.resolve(
      '@anthropic-ai/claude-agent-sdk-darwin-' + process.arch + '/claude',
    )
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
