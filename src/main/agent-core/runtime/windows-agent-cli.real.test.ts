import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { detectLocalClaudeForOwnLogin } from '../../agent/claude-code-detector'
import { CodexAppServer, resolveCodexExecutable } from '../backends/codex-app-server'
import { bindSpaceSource } from '../tools/space-source-protection'
import { killWindowsProcessTree } from './windows-agent-cli'

// 由 scripts/windows-packaged-smoke.mjs 在 Windows 上装好真实 CLI 后运行，不登录、不调用模型。
const prefix = process.env.CCLINK_WINDOWS_CLI_PREFIX ?? ''
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(process.platform !== 'win32' || !prefix)('real Windows Agent CLIs', () => {
  it('starts and stops the real Codex app-server after the personal space exists', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'cclink-codex-'))
    const release = bindSpaceSource(() => cwd)
    const server = new CodexAppServer(
      () => {},
      () => {},
    )
    try {
      expect((await resolveCodexExecutable()).startsWith(prefix)).toBe(true)
      await server.start(cwd, undefined, true)
      expect(await server.request('account/read', { refreshToken: false })).toHaveProperty(
        'account',
      )
      await server.stop()
    } finally {
      release()
      server.close()
      await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 60_000)

  it('finds and runs the real Claude Code', async () => {
    const status = await detectLocalClaudeForOwnLogin()
    expect(status.path?.startsWith(prefix)).toBe(true)
    const { stdout } = await promisify(execFile)(status.path!, ['--version'], { timeout: 30_000 })
    expect(stdout).toMatch(/^\d+\.\d+\.\d+/)
  }, 60_000)

  it('ends commands started by an Agent, not only the Agent process', async () => {
    const script =
      "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)']);console.log(c.pid);setInterval(()=>{},1e3)"
    const parent = spawn(process.execPath, ['-e', script])
    const [data] = (await once(parent.stdout, 'data')) as [Buffer]
    const grandchild = Number(data.toString().trim())
    expect(alive(grandchild)).toBe(true)
    const closed = once(parent, 'exit')
    killWindowsProcessTree(parent)
    await closed
    await expect.poll(() => alive(grandchild), { timeout: 5_000 }).toBe(false)
  }, 20_000)
})
