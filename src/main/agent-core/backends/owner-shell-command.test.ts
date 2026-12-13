import { describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { ownerShellArgv, runOwnerShellCommand } from './owner-shell-command'

describe.skipIf(process.platform === 'win32')('runOwnerShellCommand (ADR 0055)', () => {
  it('opens zsh like the Studio terminal and other shells as login shells', () => {
    expect(ownerShellArgv('pwd', { SHELL: '/bin/zsh' })).toEqual([
      '/bin/zsh',
      '-l',
      '-i',
      '-c',
      'pwd',
    ])
    expect(ownerShellArgv('pwd', { SHELL: '/bin/bash' })).toEqual(['/bin/bash', '-l', '-c', 'pwd'])
  })

  it('runs pipes and redirects in the given directory and reports the exit code', async () => {
    const dir = tmpdir()
    const ok = await runOwnerShellCommand('printf "a\\nb\\n" | wc -l && pwd', dir)
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout).toMatch(/2/)
    const failed = await runOwnerShellCommand('echo oops >&2; exit 3', dir)
    expect(failed).toMatchObject({ exitCode: 3 })
    expect(failed.stderr).toContain('oops')
  })

  it('stops at the timeout, honours cancellation and truncates long output', async () => {
    await expect(runOwnerShellCommand('sleep 5', tmpdir(), undefined, 200)).rejects.toThrow(
      '已停止',
    )
    const abort = new AbortController()
    const running = runOwnerShellCommand('sleep 5', tmpdir(), abort.signal)
    setTimeout(() => abort.abort(), 100)
    await expect(running).rejects.toThrow('已取消')
    const long = await runOwnerShellCommand(
      'head -c 5000 /dev/zero | tr "\\0" x',
      tmpdir(),
      undefined,
      10_000,
      1024,
    )
    expect(long.stdout.startsWith('x'.repeat(1024))).toBe(true)
    expect(long.stdout).toContain('已截断')
  })
})
