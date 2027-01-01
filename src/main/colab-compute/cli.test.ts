import { it, vi, expect } from 'vitest'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './cli'
import { ColabComputeService } from './service'

it.skipIf(process.platform !== 'darwin')(
  'uses a local executable with closed stdin, version fallback and exact SSH argv',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-colab-cli-'))
    const binary = join(dir, 'colab')
    const service = new ColabComputeService(dir, vi.fn())
    try {
      await writeFile(
        binary,
        `#!/bin/sh
if read anything; then exit 8; fi
case "$1" in
 --version) echo "No such option: --version" >&2; exit 2 ;;
 version) echo "Version: 0.8.1" ;;
 whoami) echo "Email: example@example.org" ;;
 sessions) echo "[debug] endpoint-1 | Hardware: T4 | Shape: standard | Variant: GPU" ;;
 usage) printf "Current balance: 2.5 compute units\\nUsage rate: 0.5/hr\\nActive assignments: 1\\n" ;;
 run) /usr/bin/head -c 5000000 /dev/zero; echo ok >&2 ;;
 exec) trap 'echo finished > "$2";exit 1' TERM; echo ok > "$3"; while :; do /bin/sleep 0.02; done ;;
 *) exit 7 ;;
esac
`,
        { mode: 0o700 },
      )
      vi.stubEnv('PATH', dir)
      expect((await runCli(['run'])).length).toBe(4 * 1024 * 1024)
      const c = new AbortController()
      const finished = join(dir, 'finished')
      const started = join(dir, 'started')
      const execution = runCli(['exec', finished, started], c.signal).catch((e) => e)
      try {
        await vi.waitFor(async () => expect(await readFile(started, 'utf8')).toContain('ok'))
      } finally {
        c.abort()
        await execution
      }
      expect(await execution).toBe(c.signal.reason)
      expect(await readFile(finished, 'utf8')).toContain('finished')
      expect(await service.refresh()).toMatchObject({
        probe: 'ready',
        cliVersion: '0.8.1',
        account: 'e***@example.org',
      })
      expect(await service.terminal('colab:endpoint-1')).toEqual({
        command: binary,
        args: ['ssh', '-s', 'debug'],
        env: {},
      })
      await expect(service.terminal('colab:stale')).rejects.toThrow('实例已变化')
    } finally {
      vi.unstubAllEnvs()
      await service.stop()
      await rm(dir, { recursive: true, force: true })
    }
  },
)
