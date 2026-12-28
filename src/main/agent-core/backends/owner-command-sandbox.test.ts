import { mkdtemp, mkdir, realpath, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { CodexAppServer } from './codex-app-server'
import { ownerCommandFilesystem } from './owner-command-sandbox'
import { verifyCodexCommandSandbox } from './command-sandbox-test-helper'

// No model or account. Use dummy files and check access inside the real command sandbox.
it.skipIf(process.platform === 'darwin' || process.env.CCLINK_TEST_OWNER_SANDBOX !== '1')(
  'enforces worker script isolation in the native command process',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-worker-sandbox-')))
    const cwd = join(root, 'affair')
    const privateDir = join(root, 'userData')
    const server = new CodexAppServer(
      () => {},
      () => {},
    )
    try {
      await mkdir(cwd)
      await mkdir(privateDir)
      const marker = join(cwd, '.owner.json')
      const schedule = join(cwd, '调度.md')
      const profileFile = join(privateDir, 'profiles.json')
      for (const p of [marker, schedule, profileFile]) await writeFile(p, 'fixture')
      await mkdir(join(root, 'codex-home'))
      vi.stubEnv('CODEX_HOME', join(root, 'codex-home'))
      const profile = {
        id: 'studio-test-command',
        filesystem: ownerCommandFilesystem({
          writable: [cwd, join(privateDir, 'selected')],
          protected: [privateDir, marker, schedule],
        }),
      }
      expect(profile.filesystem[join(privateDir, 'selected')]).toBeUndefined()
      await server.start(cwd, profile)
      const run = (command: string[]) =>
        server.request('command/exec', {
          command,
          cwd,
          permissionProfile: profile.id,
          timeoutMs: 5000,
        })
      expect(await verifyCodexCommandSandbox(run, marker, { cwd, writeProbes: [schedule] })).toBe(
        true,
      )
      const script = join(cwd, 'report.sh')
      await writeFile(
        script,
        '! ( : < "$1" ) && ! ( : >> "$2" ) && ! ( : >> "$3" ) && ! ( : >> "$4" ) && echo ok > report.txt',
      )
      const command = [
        '/bin/sh',
        script,
        profileFile,
        marker,
        schedule,
        join(root, 'ungranted.txt'),
      ]
      expect((await run(command)).exitCode).toBe(0)
      expect(await readFile(join(cwd, 'report.txt'), 'utf8')).toBe('ok\n')
      expect(await readFile(profileFile, 'utf8')).toBe('fixture')
    } finally {
      await server.stop()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  },
)
