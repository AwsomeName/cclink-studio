import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, afterEach, beforeEach, vi } from 'vitest'
import { BotWorktreeManager } from './bot-worktree-manager'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.setConfig({ testTimeout: 60000, hookTimeout: 30000 })
let home: string, root: string, manager: BotWorktreeManager
function git(...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bot-test-')))
  root = join(home, 'project')
  mkdirSync(root)
  mkdirSync(join(home, 'data'))
  manager = new BotWorktreeManager(home, join(home, 'data'))
  git('init', '-q')
  writeFileSync(join(root, 'a'), 'base\n')
  writeFileSync(join(root, 'b'), 'second\n')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init')
  writeFileSync(join(root, 'b'), 'dirty\n')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
it('isolates dependencies, captures new and modified files, verifies exactly the reviewed bytes and removes the registration', async () => {
  mkdirSync(join(root, 'node_modules'))
  const dep = join(root, 'node_modules/x')
  writeFileSync(dep, 'module')
  const tree = await manager.create(root)
  expect(git('worktree', 'list', '--porcelain')).toContain('detached')
  expect(readFileSync(join(tree.path, 'b'), 'utf8')).toBe('second\n')
  const copy = statSync(join(tree.path, 'node_modules/x'))
  expect(copy.ino).not.toBe(statSync(dep).ino)
  expect(copy.mode & 0o222).toBe(0)
  writeFileSync(join(tree.path, 'a'), 'new\n')
  writeFileSync(join(tree.path, 'new file'), 'created\n')
  const objects = git('count-objects')
  const diff = await manager.diff(root, tree)
  expect(git('count-objects')).toBe(objects)
  expect(diff.files).toEqual([
    { path: 'a', added: 1, removed: 1 },
    { path: 'new file', added: 1, removed: 0 },
  ])
  expect(diff.patch).toContain('+created')
  await expect(manager.merge(root, tree, 'old', () => {})).rejects.toThrow('差异')
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('base\n')
  await manager.merge(root, tree, diff.revision, () => {})
  expect(readFileSync(join(root, 'new file'), 'utf8')).toBe('created\n')
  expect(readFileSync(join(root, 'b'), 'utf8')).toBe('dirty\n')
  expect(git('diff', '--cached')).toBe('')
  await manager.remove(root, tree)
  expect(existsSync(tree.path)).toBe(false)
  expect(git('worktree', 'list')).not.toContain('detached')
})
it('git apply --check refuses conflicting edits without partially applying other files', async () => {
  const tree = await manager.create(root)
  writeFileSync(join(tree.path, 'a'), 'edit\n')
  writeFileSync(join(tree.path, 'other'), 'new')
  writeFileSync(join(root, 'a'), 'manual\n')
  const diff = await manager.diff(root, tree)
  await expect(manager.merge(root, tree, diff.revision, () => {})).rejects.toThrow('冲突')
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('manual\n')
  expect(existsSync(join(root, 'other'))).toBe(false)
  await manager.remove(root, tree)
})
it('rejects unsafe cache locations', async () => {
  for (const path of [root, join(home, 'data')])
    await expect(new BotWorktreeManager(path, join(home, 'data')).create(root)).rejects.toThrow(
      '隔离',
    )
})
it.skipIf(process.platform !== 'darwin')(
  'runs offline gates with real exit codes and protects both checkouts',
  async () => {
    const tree = await manager.create(root)
    const results = await manager.verify(
      root,
      tree,
      ['test -f a', 'printf "%40000s" x >&2; echo failed >&2; exit 7'],
      new AbortController().signal,
    )
    expect(results).toEqual([
      { exitCode: 0, detail: '' },
      { exitCode: 7, detail: 'xfailed' },
    ])
    expect(
      (await manager.verify(root, tree, ['echo bad > a'], new AbortController().signal))[0]
        .exitCode,
    ).not.toBe(0)
    await manager.remove(root, tree)
  },
)
it.skipIf(process.platform !== 'darwin')(
  'runs a local pnpm script offline with no dependency installation',
  async () => {
    const tree = await manager.create(root)
    writeFileSync(
      join(tree.path, 'package.json'),
      JSON.stringify({
        name: 'local-test',
        version: '1.0.0',
        scripts: { check: 'node -e "process.exit(13)"' },
      }),
    )
    const [result] = await manager.verify(
      root,
      tree,
      ['pnpm run check'],
      new AbortController().signal,
    )
    expect(result.exitCode, result.detail).toBe(13)
    expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)
    await manager.remove(root, tree)
  },
  30000,
)
