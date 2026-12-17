// Maintainer-only. Import a reviewed commit, never files from a user's workspace or a working tree.
// Run with --check to verify Studio's local snapshot without an adjacent repository or network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const pin = join(root, 'resources/cclink-space.json')
const targets = {
  app: 'resources/personal-app/template',
  'space-views': 'src/renderer/src/features/space-views',
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
function checkPages(files, pageSources) {
  assert.deepEqual(
    Object.keys(pageSources).sort(),
    Object.keys(files)
      .filter((f) => f.startsWith('space-views/'))
      .map((f) => f.slice(12))
      .sort(),
  )
  for (const ids of Object.values(pageSources))
    assert(
      Array.isArray(ids) && ids.length && ids.every((id) => typeof id === 'string' && id.length),
    )
}
function local() {
  const files = {}
  for (const [folder, dir] of Object.entries(targets)) {
    const target = join(root, dir)
    assert.equal(realpathSync(target), target)
    for (const name of readdirSync(target).sort()) {
      const path = join(target, name)
      assert(lstatSync(path).isFile(), path)
      files[folder + '/' + name] = digest(readFileSync(path))
    }
  }
  return files
}
const [, , repo, revision] = process.argv
if (repo === '--check') {
  const { commit, files, pageSources } = JSON.parse(readFileSync(pin, 'utf8'))
  checkPages(files, pageSources)
  assert.match(commit, /^[a-f0-9]{40}$/)
  assert.deepEqual(local(), files, 'cclink-space 本地文件与版本清单不一致')
  console.log('Verified cclink-space', commit)
} else {
  assert(
    repo && /^[a-f0-9]{40}$/.test(revision),
    'node scripts/vendor-space.mjs <cclink-space directory> <reviewed full commit>',
  )
  const git = (...args) => execFileSync('git', ['-C', repo, ...args])
  assert.equal(
    git('rev-parse', revision + '^{commit}')
      .toString()
      .trim(),
    revision,
  )
  const pkg = JSON.parse(git('show', revision + ':package.json').toString())
  assert.equal(pkg.name, 'cclink-space')
  assert.equal(pkg.license, 'GPL-3.0-only')
  const current = local()
  if (existsSync(pin))
    assert.deepEqual(
      current,
      JSON.parse(readFileSync(pin, 'utf8')).files,
      '请先处理 Studio 本地空间视图改动',
    )
  const incoming = new Map()
  const files = {}
  for (const line of git('ls-tree', '-r', '-z', revision, '--', ...Object.keys(targets))
    .toString()
    .split('\0')
    .filter(Boolean)) {
    const match =
      /^100644 blob ([a-f0-9]{40})\t(app|space-views)\/([A-Za-z0-9_-]+\.(?:tsx?|css|md))$/.exec(
        line,
      )
    assert(match, '仅允许普通源文件')
    const [, oid, folder, name] = match
    const bytes = git('cat-file', 'blob', oid)
    files[folder + '/' + name] = digest(bytes)
    incoming.set(join(root, targets[folder], name), bytes)
  }
  assert.deepEqual(
    Object.keys(files)
      .filter((f) => f.startsWith('app/'))
      .sort(),
    ['app/App.tsx', 'app/README.md', 'app/style.css'],
  )
  const pageSources = JSON.parse(git('show', revision + ':page-sources.json').toString())
  checkPages(files, pageSources)
  // Do not silently delete files or overwrite the Studio copy during initial adoption.
  for (const name in current) assert(Object.hasOwn(files, name), '请审核删除项 ' + name)
  if (!existsSync(pin)) assert.deepEqual(current, files)
  for (const [path, bytes] of incoming)
    if (!existsSync(path) || !bytes.equals(readFileSync(path))) writeFileSync(path, bytes)
  assert.deepEqual(local(), files)
  writeFileSync(pin, JSON.stringify({ commit: revision, files, pageSources }, null, 2) + '\n')
  console.log('Imported', incoming.size, 'files at', revision)
}
