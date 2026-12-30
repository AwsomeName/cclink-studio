import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { GitBackupError } from '../git-backup/git-backup-error'
import { GitExecutor } from '../git-backup/git-executor'
import { HubMirror } from './hub-mirror'

it('overlays fenced branches including a rebuilt orphan, retries a race and keeps rejected snapshots readable', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mirror-')))
  const image = Buffer.from([255, 216, 255, 0, 178])
  const original = GitExecutor.prototype.run
  let offline = false
  const timeouts: (number | undefined)[] = []
  let pushes = 0,
    dir = ''
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=test@localhost', ...args], {
      cwd: dir,
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
      .toString()
      .trim()
  const seed = (ref: string, parent: string, files: Record<string, string | Buffer>) => {
    git('read-tree', parent || '--empty')
    for (const [path, body] of Object.entries(files)) {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { input: body, cwd: dir })
        .toString()
        .trim()
      git(
        'update-index',
        '--add',
        '--cacheinfo',
        path.endsWith('.link') ? '120000' : '100644',
        blob,
        path,
      )
    }
    const head = git(
      'commit-tree',
      git('write-tree'),
      ...(parent ? ['-p', parent] : []),
      '-m',
      'fixture',
    )
    git('update-ref', ref, head)
    return head
  }
  const main = 'refs/hub/main',
    prefix = 'refs/hub/report/'
  const spy = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(async function (
    this: GitExecutor,
    cwd,
    args,
    auth,
    timeout,
  ) {
    if (args[0] === 'fetch') {
      timeouts.push(timeout)
      if (offline) throw Error('offline')
      if (!dir) {
        dir = cwd
        const projects = ['app', 'other', 'escape', 'link'].map((id) => ({
          id,
          repo: null,
          scope: id,
          state: 'active',
        }))
        const base = seed(main, '', {
          'projects/registry.json': JSON.stringify({ projects }),
          'reports/other/old.md': 'old',
        })
        seed(prefix + 'app', base, { 'reports/app/中文.png': image })
        seed(prefix + 'other', '', { 'reports/other/new.md': 'new' })
        seed(prefix + 'escape', base, { 'reports/app/wrong.md': 'wrong' })
        seed(prefix + 'link', base, { 'reports/link/s.link': 'elsewhere' })
        seed(prefix + 'unknown', base, { 'reports/unknown/a.md': 'bad' })
      }
    } else if (args[0] === 'push') {
      pushes++
      if (pushes === 1) {
        seed(main, git('rev-parse', main), { 'new.md': 'race' })
        throw new GitBackupError('REMOTE_CONFLICT', 'race')
      }
      if (pushes === 3) throw Error('protected')
      expect(args).toEqual([
        'push',
        'https://github.com/test/hub.git',
        expect.stringMatching(/^[a-f0-9]+:refs\/heads\/main$/),
      ])
      git('update-ref', main, args[2].split(':')[0])
    } else return original.call(this, cwd, args, auth, timeout)
    return { stdout: '', stderr: '' }
  })
  try {
    const sync = () =>
      new HubMirror(root, { authentication: async () => null, token: () => 'stub' }).sync(
        'test/hub',
        new AbortController().signal,
        true,
      )
    const result = await sync()
    expect(result.archive).toBe('archived')
    expect(result.branches.filter((b) => b.result === 'rejected').map((b) => b.projectId)).toEqual([
      'escape',
      'link',
      'unknown',
    ])
    expect(await result.files.find((f) => f.path.endsWith('.png'))!.read()).toEqual(image)
    expect(git('show', main + ':reports/other/old.md')).toBe('old')
    expect(git('show', main + ':reports/other/new.md')).toBe('new')
    expect(git('show', main + ':new.md')).toBe('race')
    await sync()
    expect(pushes).toBe(2)
    seed(prefix + 'other', '', { 'reports/other/new.md': 'again' })
    const pending = await sync()
    expect(pending.archive).toBe('pending')
    expect(pending.archiveWarning).toContain('归档')
    expect(pending.fetchWarning).toBeUndefined()
    offline = true
    const stale = await sync()
    expect(stale.fetchWarning).toContain('GitHub')
    expect(stale.archiveWarning).toBeUndefined()
    expect(stale.files).toHaveLength(pending.files.length)
    expect(timeouts[0]).toBe(300_000)
    expect(timeouts.slice(1).every((t) => t === 120_000)).toBe(true)
    expect((await pending.files.find((f) => f.path.endsWith('new.md'))!.read()).toString()).toBe(
      'again',
    )
  } finally {
    spy.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}, 20000)
it.skipIf(process.platform === 'win32')(
  'limits gh to an isolated GitHub transfer and clears inherited credentials',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mirror-auth-')))
    try {
      const gitPath = join(root, 'git-stub')
      await writeFile(
        gitPath,
        `#!/bin/sh
test -z "$GH_TOKEN$GITHUB_TOKEN" || exit 2
test "$GIT_CONFIG_GLOBAL" = /dev/null && test "$GIT_CONFIG_NOSYSTEM" = 1 || exit 3
printf '%s\\n' "$@"
`,
        { mode: 0o700 },
      )
      vi.stubEnv('GH_TOKEN', 'mock').stubEnv('GITHUB_TOKEN', 'mock')
      const git = new GitExecutor({
        gitPath,
        ghHelper: '/test dir/gh',
        isolatedConfig: true,
        askPassDirectory: root,
      })
      expect((await git.run(root, ['status'])).stdout).not.toContain('git-credential')
      expect(
        (await git.run(root, ['ls-remote', 'https://github.com/test/hub.git'])).stdout,
      ).toContain("!'/test dir/gh' auth git-credential")
      await expect(
        git.run(root, ['ls-remote', 'https://invalid.example/test/hub.git']),
      ).rejects.toThrow('认证目标')
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  },
)
