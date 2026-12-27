import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BotWorktreeManager, hashText } from '../bot-supervisor/bot-worktree-manager'
import * as locks from '../fs/product-fs-guard'
import { WorkspaceWorktreeService, type WorktreePolicy } from './workspace-worktree-service'

vi.setConfig({ testTimeout: 60000 })

const branch = 'delegate/test'
const removeBoth = () => ({ directory: true, branch: true })
const put = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text)
const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8')

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'M4',
      GIT_COMMITTER_NAME: 'M4',
      GIT_AUTHOR_EMAIL: 'test@example.org',
      GIT_COMMITTER_EMAIL: 'test@example.org',
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    },
  }).trim()
}

function setup(home: string) {
  const root = join(home, 'repo'),
    data = join(home, 'data'),
    cache = join(home, 'cache')
  mkdirSync(root)
  mkdirSync(data)
  git(root, 'init', '-q', '-b', 'main')
  put(root, 'a', 'base\n')
  git(root, 'add', 'a')
  git(root, 'commit', '-qm', 'init')
  const head = git(root, 'rev-parse', 'HEAD')
  const policy: WorktreePolicy = {
    prefix: 'session-worktree-',
    dependencies: 'none',
    parent: async () => cache,
  }
  const service = (overrides: Partial<WorktreePolicy> = {}) =>
    new WorkspaceWorktreeService({ ...policy, ...overrides }, data)
  return { home, root, data, cache, head, service, trees: service() }
}

const test = it.extend<{ repo: ReturnType<typeof setup> }>({
  repo: async ({}, use) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-m4-')))
    try {
      const repo = setup(home)
      try {
        await use(repo)
      } finally {
        const rows = git(repo.root, 'worktree', 'list', '--porcelain', '-z').split('\0\0')
        for (const row of rows.slice(1).filter(Boolean)) {
          const path = row.split('\0')[0].slice('worktree '.length)
          git(repo.root, 'worktree', 'remove', '--force', path)
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
      expect(existsSync(home)).toBe(false)
    }
  },
})

test('matches the pre-refactor fingerprint from 5135ccd5 byte for byte', async ({ repo }) => {
  const { root, head, trees } = repo
  put(root, 'a', 'new\n')
  put(root, 'extra', 'added\n')
  expect(head).toBe('ce493f96a9ed6ee6daa9e5ef655a971ab6282052')
  expect(await trees.fingerprintRoot(root)).toBe(
    '3687b34817226cf3e36d8538273bbfe1a14119072ed855c8984301c7bc821c31',
  )
})

test('accepts a legacy temp registration through review, merge and cleanup, creates only in the persistent project cache', async ({
  repo,
}) => {
  const { home, root, head, cache, data } = repo
  const legacy = join(home, 'temp')
  mkdirSync(legacy)
  const tree = { path: join(legacy, 'bot-worktree-123ABC'), base: head }
  git(root, 'worktree', 'add', '-q', '--detach', tree.path, head)
  const bot = new BotWorktreeManager(cache, data, legacy)
  put(tree.path, 'a', 'reviewed\n')
  await expect(new BotWorktreeManager(cache, data).diff(root, tree)).rejects.toThrow()
  await expect(bot.verify(root, tree, [], new AbortController().signal)).resolves.toEqual([])
  const diff = await bot.diff(root, tree)
  expect(diff.patch).toContain('+reviewed')
  const approved = await bot.merge(root, tree, diff.revision, () => {})
  expect(approved.head).toBe(head)
  expect(read(root, 'a')).toBe('reviewed\n')
  await bot.remove(root, tree)
  expect(existsSync(tree.path)).toBe(false)
  const next = await bot.create(root, undefined, approved)
  expect(dirname(next.path)).toBe(join(cache, hashText(root)))
  expect(read(next.path, 'a')).toBe('reviewed\n')
  await expect(bot.forgetMissing(root, next)).rejects.toThrow('已恢复')
  rmSync(next.path, { recursive: true })
  await bot.forgetMissing(root, next)
  expect(git(root, 'worktree', 'list')).not.toContain(next.path)
})

test('pins base and isolates the index and object store for patches and content-free snapshots', async ({
  repo,
}) => {
  const { trees, root, head } = repo
  mkdirSync(join(root, 'node_modules'))
  put(root, 'node_modules/x', 'dep')
  put(root, 'a', 'user\n')
  git(root, 'add', 'a')
  const tree = await trees.create(root, { base: head.slice(0, 10), branch })
  expect(tree).toMatchObject({ branch, base: head })
  expect(read(tree.path, 'a')).toBe('base\n')
  expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)
  const count = git(root, 'count-objects')
  expect(await trees.snapshot(root, tree)).toEqual(new Map())
  put(tree.path, 'a', 'first\n')
  put(tree.path, 'b\tfile', 'added\n')
  const first = await trees.snapshot(root, tree)
  expect([...first.keys()]).toEqual(['a', 'b\tfile'])
  expect(first.get('a')).toMatch(/^[0-9a-f]{64}$/)
  put(tree.path, 'a', 'second\n')
  const second = await trees.snapshot(root, tree)
  expect(first.get('a')).not.toBe(second.get('a'))
  expect(first.get('b\tfile')).toBe(second.get('b\tfile'))
  expect((await trees.changes(root, tree)).patch).toContain('+second')
  put(tree.path, 'a', 'password=example-value\n')
  await expect(trees.changes(root, tree)).rejects.toThrow('凭证')
  expect(git(root, 'count-objects')).toBe(count)
  expect(git(root, 'show', ':a')).toBe('user')
  expect(git(tree.path, 'diff', '--cached')).toBe('')
})

test('refuses stale review, revoked approval and conflicting root edits without applying any files', async ({
  repo,
}) => {
  const { trees, root } = repo
  const tree = await trees.create(root, { branch })
  put(tree.path, 'a', 'edit\n')
  const old = await trees.changes(root, tree)
  put(tree.path, 'extra', 'new')
  const check = vi.fn()
  await expect(trees.applyReviewed(root, tree, old.revision, check)).rejects.toThrow('差异')
  const { revision } = await trees.changes(root, tree)
  check.mockImplementationOnce(() => {
    throw Error('revoked')
  })
  await expect(trees.applyReviewed(root, tree, revision, check)).rejects.toThrow('失效')
  expect(read(root, 'a')).toBe('base\n')
  put(root, 'a', 'conflict\n')
  await expect(trees.applyReviewed(root, tree, revision, check)).rejects.toThrow('冲突')
  expect(check).toHaveBeenCalledOnce()
  expect(read(root, 'a')).toBe('conflict\n')
  expect(existsSync(join(root, 'extra'))).toBe(false)
  expect(git(root, 'diff', '--cached')).toBe('')
})

test('rejects invalid bases, invalid and existing branches, non-root paths, unborn HEAD and non-repositories', async ({
  repo,
}) => {
  const { trees, root, home, cache, head } = repo
  for (const base of ['', '-h', 'a\0b', 'HEAD\n', 'a'.repeat(201), 'missing', 'HEAD:a'])
    await expect(trees.create(root, { base, branch })).rejects.toThrow()
  for (const name of ['--force', 'bad..name', 'main'])
    await expect(trees.create(root, { branch: name })).rejects.toThrow()
  const sub = join(root, 'sub')
  mkdirSync(sub)
  await expect(trees.create(sub, { branch })).rejects.toThrow('根')
  await expect(trees.create(home, { branch })).rejects.toThrow()
  git(home, 'init', '-q')
  await expect(trees.create(home, { branch })).rejects.toThrow()
  expect(await trees.fingerprintRoot(home)).toBeUndefined()
  expect(git(root, 'rev-parse', 'main')).toBe(head)
  expect(git(root, 'branch', '--list', branch)).toBe('')
  expect(existsSync(cache)).toBe(false)
})

test('rejects project, app data and symlinked parents before creating a directory or ref', async ({
  repo,
}) => {
  const { root, data, home, service } = repo
  const alias = join(home, 'alias')
  symlinkSync(data, alias)
  for (const dir of [root, data, alias]) {
    const parent = async () => join(dir, 'unsafe')
    await expect(service({ parent }).create(root, { branch })).rejects.toThrow('隔离')
    expect(existsSync(join(dir, 'unsafe'))).toBe(false)
  }
  expect(git(root, 'branch', '--list', branch)).toBe('')
})

test('protects scratch output and cleans it even if the callback throws', async ({ repo }) => {
  const { trees, root, cache } = repo
  await expect(
    trees.withScratch(root, 'gate', async (dir) => {
      expect(statSync(dir).mode & 0o077).toBe(0)
      put(dir, 'output', 'test')
      throw Error('gate failed')
    }),
  ).rejects.toThrow('gate failed')
  expect(readdirSync(cache)).toEqual([])
})

test('rejects Bot-only inheritance, forced cleanup and missing-tree retirement under session policy', async ({
  repo,
}) => {
  const { trees, root, head, cache, service } = repo
  await expect(trees.create(root, { prior: { head, base: head }, branch })).rejects.toThrow('Bot')
  expect(existsSync(cache)).toBe(false)
  expect(git(root, 'branch', '--list', branch)).toBe('')
  const tree = await trees.create(root, { branch })
  put(tree.path, 'a', 'pending')
  await expect(trees.gateInputs(tree.path)).rejects.toThrow('Bot')
  await expect(trees.assertTree(root, { ...tree, baseHead: head })).rejects.toThrow('Bot')
  await expect(trees.applyReviewedForBot(root, tree, '', () => {})).rejects.toThrow('Bot')
  await expect(
    service({ parent: async () => join(cache, 'other'), legacyCache: cache }).assertTree(
      root,
      tree,
    ),
  ).rejects.toThrow('失效')
  await expect(trees.removeDisposable(root, tree)).rejects.toThrow('Bot')
  await expect(service({ prefix: 'bot-worktree-' }).removeDisposable(root, tree)).rejects.toThrow()
  expect(read(tree.path, 'a')).toBe('pending')
  rmSync(tree.path, { recursive: true })
  await expect(trees.forgetMissing(root, tree)).rejects.toThrow('Bot')
  expect(git(root, 'worktree', 'list')).toContain(tree.path)
})

test('rejects a different project, forged path, replaced Git metadata, symlink or switched branch', async ({
  repo,
}) => {
  const { trees, root, home, cache } = repo
  const tree = await trees.create(root, { branch })
  const sibling = await trees.create(root, { branch: 'delegate/sibling' })
  await expect(trees.assertTree(root, { ...tree, base: '--help' })).rejects.toThrow()
  await expect(
    trees.assertTree(root, { ...tree, path: join(cache, 'wrong-prefix') }),
  ).rejects.toThrow()
  await expect(
    trees.assertTree(root, { ...tree, path: join(home, 'session-worktree-Abc') }),
  ).rejects.toThrow()
  const other = join(home, 'unrelated')
  mkdirSync(other)
  git(other, 'init', '-q')
  await expect(trees.assertTree(other, tree)).rejects.toThrow()
  const dotGit = read(tree.path, '.git')
  put(tree.path, '.git', read(sibling.path, '.git'))
  await expect(trees.assertTree(root, tree)).rejects.toThrow()
  put(tree.path, '.git', dotGit)
  const moved = join(home, 'moved')
  renameSync(tree.path, moved)
  symlinkSync(moved, tree.path)
  try {
    await expect(trees.assertTree(root, tree)).rejects.toThrow()
  } finally {
    rmSync(tree.path)
    renameSync(moved, tree.path)
  }
  git(tree.path, 'switch', '-qc', 'unexpected')
  await expect(trees.assertTree(root, tree)).rejects.toThrow('分支')
  await expect(trees.removeIf(root, tree, removeBoth)).rejects.toThrow('分支')
  expect(existsSync(tree.path)).toBe(true)
})

test('does not reuse or reset an existing branch, even if the requested base differs', async ({
  repo,
}) => {
  const { trees, root, head, cache } = repo
  git(root, 'branch', branch)
  git(root, 'commit', '--allow-empty', '-qm', 'later')
  await expect(trees.create(root, { branch })).rejects.toThrow('已存在')
  expect(git(root, 'rev-parse', branch)).toBe(head)
  expect(existsSync(cache)).toBe(false)
})

test('preserves an identical branch created externally between preflight and worktree add', async ({
  repo,
}) => {
  const { root, head, service, cache } = repo
  const trees = service({
    parent: async () => {
      git(root, 'branch', branch)
      return cache
    },
  })
  await expect(trees.create(root, { branch })).rejects.toThrow(branch)
  expect(git(root, 'rev-parse', branch)).toBe(head)
  expect(readdirSync(cache)).toEqual([])
})

test('rolls back only the new worktree and a still merged branch after cancellation', async ({
  repo,
}) => {
  const { root, cache, service, head } = repo
  for (const unmerged of [false, true]) {
    const base = unmerged ? git(root, 'commit-tree', 'HEAD^{tree}', '-p', head, '-m', 'side') : head
    const controller = new AbortController()
    const trees = service({
      parent: async () => {
        controller.abort()
        return cache
      },
    })
    const creating = trees.create(root, { branch, base, signal: controller.signal })
    if (unmerged) {
      await expect(creating).rejects.toThrow(branch)
      expect(git(root, 'rev-parse', branch)).toBe(base)
    } else {
      await expect(creating).rejects.toThrow()
      expect(git(root, 'branch', '--list', branch)).toBe('')
    }
    expect(readdirSync(cache)).toEqual([])
    expect(git(root, 'worktree', 'list')).not.toContain(cache)
  }
})

test('does not return a Bot baseline when applying a session patch', async ({ repo }) => {
  const { root, trees } = repo
  const tree = await trees.create(root, { branch })
  expect(tree).not.toHaveProperty('baseHead')
  put(tree.path, 'a', 'approved\n')
  const { revision } = await trees.changes(root, tree)
  const objects = git(root, 'count-objects')
  await expect(trees.applyReviewed(root, tree, revision, () => {})).resolves.toBeUndefined()
  expect(git(root, 'count-objects')).toBe(objects)
  expect(read(root, 'a')).toBe('approved\n')
})

function failCheckout(root: string) {
  put(root, '.gitattributes', 'a filter=broken\n')
  git(root, 'add', '.gitattributes')
  git(root, 'commit', '-qm', 'attributes')
  git(root, 'config', 'filter.broken.required', 'true')
  git(root, 'config', 'filter.broken.smudge', 'false')
}

test('rolls back a new branch when Git fails checkout and drops the registration', async ({
  repo,
}) => {
  const { root, trees, cache } = repo
  failCheckout(root)
  await expect(trees.create(root, { branch })).rejects.toThrow(/smudge|filter/)
  expect(git(root, 'worktree', 'list')).not.toContain(cache)
  expect(readdirSync(cache)).toEqual([])
  expect(git(root, 'branch', '--list', branch)).toBe('')
})

test('names and preserves the branch if a failed checkout left no ownership evidence', async ({
  repo,
}) => {
  const { root, trees, cache } = repo
  failCheckout(root)
  git(root, 'config', 'core.logAllRefUpdates', 'false')
  await expect(trees.create(root, { branch })).rejects.toThrow(branch)
  expect(git(root, 'worktree', 'list')).not.toContain(cache)
  expect(readdirSync(cache)).toEqual([])
  expect(git(root, 'rev-parse', branch)).toBe(git(root, 'rev-parse', 'HEAD'))
})

for (const flag of ['assume-unchanged', 'skip-worktree'])
  test(`detects edits hidden by --${flag} without changing the worktree index`, async ({
    repo,
  }) => {
    const { root, trees } = repo
    const tree = await trees.create(root, { branch })
    git(tree.path, 'update-index', '--' + flag, 'a')
    const marked = git(tree.path, 'ls-files', '-v')
    expect((await trees.inspect(root, tree)).dirty).toEqual([])
    put(tree.path, 'a', 'edit\n')
    expect(git(tree.path, 'status', '--porcelain')).toBe('')
    expect((await trees.changes(root, tree)).patch).toContain('+edit')
    expect((await trees.snapshot(root, tree)).has('a')).toBe(true)
    expect((await trees.inspect(root, tree)).dirty).toEqual(['a'])
    expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
      state: { dirty: ['a'] },
      directory: false,
      branch: false,
    })
    expect(read(tree.path, 'a')).toBe('edit\n')
    expect(git(tree.path, 'ls-files', '-v')).toBe(marked)
  })

test('reports tracked, untracked and ignored paths and refuses unsafe removal even when requested', async ({
  repo,
}) => {
  const { root, trees, head } = repo
  put(root, '.git/info/exclude', '.env\nnode_modules/\n')
  const tree = await trees.create(root, { branch })
  put(tree.path, 'a', 'edited')
  git(tree.path, 'add', 'a')
  put(tree.path, 'untracked\nname', 'new')
  put(tree.path, '.env', 'private')
  const state = await trees.inspect(root, tree)
  expect(state).toEqual({
    head,
    branch,
    dirty: ['a', 'untracked\nname'],
    ignored: ['.env'],
    merged: true,
    truncated: false,
  })
  expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
    directory: false,
    branch: false,
  })
  git(tree.path, 'restore', '--source=HEAD', '--staged', '--worktree', 'a')
  rmSync(join(tree.path, 'untracked\nname'))
  expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
    directory: false,
    branch: false,
    state: { dirty: [], ignored: ['.env'] },
  })
  expect(read(tree.path, '.env')).toBe('private')
  rmSync(join(tree.path, '.env'))
  expect(
    await trees.removeIf(root, tree, () => {
      put(tree.path, '.env', 'late')
      return removeBoth()
    }),
  ).toMatchObject({ directory: false, branch: false })
  expect(read(tree.path, '.env')).toBe('late')
  rmSync(join(tree.path, '.env'))
  expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
    directory: true,
    branch: true,
  })
  expect(existsSync(tree.path)).toBe(false)
  expect(git(root, 'branch', '--list', branch)).toBe('')
})

test('keeps a branch with an unmerged base and preserves a tree if HEAD moved during decision', async ({
  repo,
}) => {
  const { root, trees } = repo
  const tree = await trees.create(root, { branch })
  expect(
    await trees.removeIf(root, tree, () => {
      git(tree.path, 'commit', '--allow-empty', '-qm', 'moved')
      return removeBoth()
    }),
  ).toMatchObject({ directory: false, branch: false })
  const side = git(tree.path, 'rev-parse', 'HEAD')
  expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
    directory: true,
    branch: false,
    state: { merged: false },
  })
  expect(git(root, 'rev-parse', branch)).toBe(side)
  const second = await trees.create(root, { branch: 'delegate/other', base: branch })
  expect(await trees.removeIf(root, second, removeBoth)).toMatchObject({
    directory: true,
    branch: false,
    state: { merged: false },
  })
  expect(git(root, 'rev-parse', 'delegate/other')).toBe(side)
})

test('keeps a branch checked out elsewhere and leaves truncated results untouched', async ({
  repo,
}) => {
  const { root, trees, home } = repo
  const tree = await trees.create(root, { branch })
  const other = join(home, 'other')
  git(root, 'worktree', 'add', '-q', '--force', other, branch)
  expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
    directory: false,
    branch: false,
  })
  git(root, 'worktree', 'remove', other)
  for (let i = 0; i < 1001; i++) put(tree.path, String(i), '')
  expect(await trees.removeIf(root, tree, removeBoth)).toMatchObject({
    directory: false,
    branch: false,
    state: { truncated: true },
  })
  expect(existsSync(tree.path)).toBe(true)
})

test('serializes Bot and session create, apply and removal from both a linked checkout and the main root', async ({
  repo,
}) => {
  const { root, home, service, cache } = repo
  const linked = join(home, 'linked')
  git(root, 'worktree', 'add', '-q', '--detach', linked)
  const original = locks.withFeatureLock
  const keys = new Set<string>()
  let active = 0,
    completed = 0
  const spy = vi.spyOn(locks, 'withFeatureLock').mockImplementation((key, task) =>
    original(key, async () => {
      keys.add(key)
      expect(++active).toBe(1)
      try {
        return await task()
      } finally {
        active--
        completed++
      }
    }),
  )
  try {
    const parent = async () => {
      expect(active).toBe(1)
      return cache
    }
    const bot = service({ prefix: 'bot-worktree-', parent })
    const session = service({ parent })
    const [a, b] = await Promise.all([bot.create(root), session.create(linked, { branch })])
    put(a.path, 'a', 'reviewed\n')
    const { revision } = await service({ prefix: 'bot-worktree-' }).changes(root, a)
    const [prior, inputs] = await Promise.all([
      bot.applyReviewedForBot(root, a, revision, () => {
        expect(active).toBe(1)
      }),
      bot.gateInputs(a.path),
      session.removeIf(linked, b, () => {
        expect(active).toBe(1)
        return removeBoth()
      }),
    ])
    expect(inputs?.has('a')).toBe(true)
    expect(read(root, 'a')).toBe('reviewed\n')
    git(root, 'commit', '--allow-empty', '-qm', 'parallel')
    const inherited = await bot.create(root, { prior })
    expect(read(inherited.path, 'a')).toBe('reviewed\n')
    await bot.removeDisposable(root, inherited)
    const c = await session.create(linked, { branch })
    await Promise.all([bot.removeDisposable(root, a), session.removeIf(linked, c, removeBoth)])
    expect(completed).toBe(10)
    expect(keys.size).toBe(1)
    expect([...keys][0]).toContain(realpathSync(join(root, '.git')))
    expect(readdirSync(cache)).toEqual([])
  } finally {
    spy.mockRestore()
  }
})
