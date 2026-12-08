import { mkdtemp, mkdir, realpath, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { CodexAppServer, resolveCodexExecutable } from './codex-app-server'
import { codexCommandProfile, verifyCodexCommandSandbox } from './owner-command-sandbox'

// No model or account. Use dummy files and check access inside the real command sandbox.
it.skipIf(process.env.CCLINK_TEST_OWNER_SANDBOX !== '1')(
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
      const profile = codexCommandProfile({
        ownerId: 'bot',
        affairId: 'affair',
        level: 'full',
        cwd,
        project: cwd,
        writable: [cwd, join(privateDir, 'selected')],
        protected: [privateDir, marker, schedule],
        externalEvidence: false,
      })!
      expect(profile.filesystem[join(privateDir, 'selected')]).toBeUndefined()
      await server.start(cwd, profile)
      const verified = await verifyCodexCommandSandbox(server, profile.id, cwd, marker)
      const health = await server.request('command/exec', {
        command: ['/bin/sh', '-c', 'printf ready'],
        cwd,
        permissionProfile: profile.id,
      })
      if (health.exitCode !== 0) {
        // The macOS keychain isolation layer can prohibit a nested Seatbelt. Keep it
        // intact: the actual endpoint must fail and must never attest this run.
        expect(process.platform).toBe('darwin')
        expect(health.stderr).toMatch(/sandbox_apply: Operation not permitted/)
        expect(verified).toBe(false)
        expect(await readFile(profileFile, 'utf8')).toBe('fixture')
        console.info(
          'Native command sandbox unavailable inside the credential guard; execution failed closed',
        )
      } else expect(verified).toBe(true)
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
      if (verified) {
        const result = await server.request('command/exec', {
          command,
          cwd,
          permissionProfile: profile.id,
        })
        expect(result.exitCode).toBe(0)
      } else {
        // Independently verify the same native filesystem profile in a single Seatbelt
        // using the offline sandbox subcommand and a disposable, empty home.
        const home = join(root, 'codex-home')
        const rules = Object.entries(profile.filesystem)
          .map(([path, access]) => JSON.stringify(path) + '=' + JSON.stringify(access))
          .join(',')
        await promisify(execFile)(
          await resolveCodexExecutable(),
          [
            'sandbox',
            '-P',
            profile.id,
            '-c',
            'default_permissions=":read-only"',
            '-c',
            'permissions.' + profile.id + '.filesystem={' + rules + '}',
            '-c',
            'permissions.' + profile.id + '.network.enabled=false',
            '-c',
            'cli_auth_credentials_store="file"',
            '-c',
            'mcp_oauth_credentials_store="file"',
            '--',
            ...command,
          ],
          { cwd, env: { HOME: home, CODEX_HOME: home, PATH: '/bin:/usr/bin' }, timeout: 5000 },
        )
      }
      expect(await readFile(join(cwd, 'report.txt'), 'utf8')).toBe('ok\n')
      expect(await readFile(profileFile, 'utf8')).toBe('fixture')
    } finally {
      await server.stop()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  },
)
