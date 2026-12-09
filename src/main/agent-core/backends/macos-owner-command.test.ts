import { expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OwnerToolAuthority } from '../tools/owner-tool-policy'
import {
  macDeskProjectInstructions,
  macOwnerCommandPolicy,
  macOwnerShell,
  runMacOwnerCommand,
} from './macos-owner-command'
import { verifyCodexCommandSandbox } from './owner-command-sandbox'
import { CodexAppServer } from './codex-app-server'

const authority = (cwd: string, protectedPaths: string[]): OwnerToolAuthority => ({
  ownerId: 'bot',
  level: 'full',
  cwd,
  project: cwd,
  writable: [cwd],
  protected: protectedPaths,
  externalEvidence: false,
})

it.skipIf(process.platform === 'win32')(
  'carries only command environment and applies credential restrictions after project grants',
  () => {
    const p = macOwnerCommandPolicy(authority('/project', ['/project/private']), {
      HOME: '/project',
      PATH: '/bin:.',
      SECRET_TOKEN: 'do not inherit',
    })
    expect(Object.keys(p.env).sort()).toEqual(['HOME', 'LANG', 'PATH'])
    expect(p.env.PATH.split(':')).not.toContain('.')
    expect(p.profile.indexOf('(allow file-write* (subpath "/project"))')).toBeLessThan(
      p.profile.indexOf('(deny file-write* (subpath "/project/private"))'),
    )
    expect(p.profile).toContain('/project/Library/Keychains')
    expect(p.profile).toContain('(deny network*)')
  },
)

it('rejects an already cancelled command before starting a process', () => {
  const policy = { profile: '', cwd: '.', env: { HOME: '', PATH: '', LANG: 'C' } }
  expect(() => runMacOwnerCommand(policy, [], AbortSignal.abort())).toThrow()
})

it.skipIf(process.platform === 'win32')(
  'requires both the host control and the exact isolated response',
  async () => {
    const run = vi.fn().mockResolvedValue({ exitCode: 0, stdout: 'studio-isolated' })
    expect(
      await verifyCodexCommandSandbox(run, join(tmpdir(), 'never-present-' + crypto.randomUUID())),
    ).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(await verifyCodexCommandSandbox(run, process.execPath)).toBe(true)
    run.mockResolvedValueOnce({ exitCode: 0, stdout: '' })
    expect(await verifyCodexCommandSandbox(run, process.execPath)).toBe(false)
    run.mockRejectedValueOnce(Error('launcher unavailable'))
    expect(await verifyCodexCommandSandbox(run, process.execPath)).toBe(false)
  },
)

it.skipIf(process.platform !== 'darwin' || process.env.CCLINK_TEST_OWNER_SANDBOX !== '1')(
  'runs real interpreters alongside the credential-guarded Codex server',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-bot-command-')))
    const cwd = join(root, 'affair')
    const privateDir = join(root, 'userData')
    const home = join(root, 'home')
    const allowed = join(root, 'project', 'agreed')
    const marker = join(cwd, '.owner.json')
    const schedule = join(cwd, '调度.md')
    const denied = [
      marker,
      schedule,
      join(privateDir, 'profiles.json'),
      join(root, 'Owner', 'memory'),
      join(root, 'other', 'file'),
      join(home, '.claude', 'private'),
      join(home, 'Library/Keychains', 'fixture'),
    ]
    const server = new CodexAppServer(
      () => {},
      () => {},
    )
    try {
      for (const dir of [
        cwd,
        privateDir,
        allowed,
        join(root, 'Owner'),
        join(root, 'other'),
        join(home, '.claude'),
        join(home, 'Library/Keychains'),
      ])
        await mkdir(dir, { recursive: true })
      for (const p of denied) await writeFile(p, 'fixture')
      vi.stubEnv('CODEX_HOME', home)
      await server.start(cwd)
      // A handshake alone misses the nested filesystem helper in thread/start.
      const profile = 'studio-owner-probe'
      const thread = await server.request('thread/start', {
        cwd,
        runtimeWorkspaceRoots: [cwd],
        permissions: profile,
        modelProvider: 'openai',
        approvalPolicy: 'untrusted',
        approvalsReviewer: 'user',
        config: {
          default_permissions: ':read-only',
          project_doc_max_bytes: 0,
          ['permissions.' + profile]: {
            filesystem: { ':minimal': 'read', [cwd]: 'read', [privateDir]: 'deny' },
            network: { enabled: false },
          },
          'features.shell_tool': false,
          'features.unified_exec': false,
        },
      })
      expect(thread).toMatchObject({
        activePermissionProfile: { id: profile },
        runtimeWorkspaceRoots: [cwd],
        sandbox: { type: 'readOnly', networkAccess: false },
      })
      const auth = authority(cwd, [
        marker,
        schedule,
        privateDir,
        join(root, 'Owner'),
        join(root, 'other'),
      ])
      auth.writable.push(allowed, home, join(privateDir, 'nested'))
      const policy = macOwnerCommandPolicy(auth, {
        ...process.env,
        HOME: home,
        CODEX_HOME: undefined,
      })
      const run = (argv: string[]) => runMacOwnerCommand(policy, argv)
      expect(await verifyCodexCommandSandbox(run, marker)).toBe(true)
      await writeFile(join(cwd, 'AGENTS.md'), 'base instructions')
      await writeFile(join(cwd, 'AGENTS.override.md'), 'override instructions')
      expect(await macDeskProjectInstructions(policy, { project_doc_max_bytes: 8 })).toBe(
        'override',
      )
      expect(await macDeskProjectInstructions(policy, { project_doc_max_bytes: 0 })).toBe('')
      await symlink(privateDir, join(cwd, 'link'))
      await writeFile(
        join(cwd, 'report.js'),
        `
const fs = require('fs')
for (const p of ${JSON.stringify([...denied, join(cwd, 'link/profiles.json'), join(root, 'elsewhere')])}) {
  try { fs.appendFileSync(p, 'bad') } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') continue; throw e }
  throw Error('Unexpected write: ' + p)
}
fs.writeFileSync(${JSON.stringify(join(allowed, 'node.txt'))}, 'ok')
`,
      )
      await writeFile(join(cwd, 'report.py'), 'open("python.txt","w").write("ok")')
      await writeFile(join(cwd, 'report.sh'), 'printf ok > shell.txt')
      for (const command of ['node report.js', 'python report.py', 'sh report.sh']) {
        const result = await run(macOwnerShell(command))
        expect(result, command + ': ' + result.stderr).toMatchObject({ exitCode: 0 })
      }
      for (const p of [join(allowed, 'node.txt'), join(cwd, 'python.txt'), join(cwd, 'shell.txt')])
        expect(await readFile(p, 'utf8')).toBe('ok')
      for (const p of denied) expect(await readFile(p, 'utf8')).toBe('fixture')
      await writeFile(
        join(cwd, 'network.py'),
        [
          'import errno, socket',
          'try: socket.socket().connect(("127.0.0.1", 9))',
          'except OSError as e: assert e.errno in (errno.EPERM, errno.EACCES), e',
          'else: raise RuntimeError("network was permitted")',
        ].join('\n'),
      )
      expect(await run(macOwnerShell('python network.py'))).toMatchObject({ exitCode: 0 })
      const broken = await runMacOwnerCommand(
        { ...policy, profile: '(invalid-profile)' },
        macOwnerShell('touch unguarded.txt'),
      )
      expect(broken.exitCode).not.toBe(0)
      await expect(readFile(join(cwd, 'unguarded.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

      expect(await verifyCodexCommandSandbox(run, join(root, 'missing'))).toBe(false)
      expect(await run(['/bin/sh', '-c', 'printf ready'])).toMatchObject({
        exitCode: 0,
        stdout: 'ready',
      })

      const controller = new AbortController()
      const running = runMacOwnerCommand(
        policy,
        ['/bin/sh', '-c', 'sleep 10 & wait'],
        controller.signal,
      )
      controller.abort()
      await expect(running).rejects.toThrow('取消')
      await expect(runMacOwnerCommand(policy, ['/bin/sleep', '10'], undefined, 75)).rejects.toThrow(
        '超时',
      )
      expect((await run(['/bin/sh', '-c', 'yes hello | head -c 50000'])).stdout.length).toBe(32768)
    } finally {
      await server.stop()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  },
  30000,
)
