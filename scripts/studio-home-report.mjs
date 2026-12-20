// Run from a Studio checkout. No network, no committing, and no Git settings in the app.
// node scripts/studio-home-report.mjs <project root> <clean Hub checkout> [--write]
import { runnerImport } from 'vite'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const [project, hub, flag, ...extra] = process.argv.slice(2)
assert(
  project && hub && (!flag || flag === '--write') && !extra.length,
  '用法：node scripts/studio-home-report.mjs 项目根目录 Hub目录 [--write]',
)
const root = await realpath(project),
  board = await realpath(hub)
assert.notEqual(root, board)
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const repo = (path) =>
  git(path, 'remote', 'get-url', 'origin')
    .replace(/^(https:\/\/github\.com\/|git@github\.com:)/, '')
    .replace(/\.git$/, '')
const base = dirname(fileURLToPath(import.meta.url))
const {
  module: { parseProjectHome, receiptSchema },
} = await runnerImport(resolve(base, '../src/shared/project-home-v2.ts'), { configFile: false })
async function regular(file, max = 131072) {
  const stat = await lstat(file)
  assert(
    stat.isFile() && stat.size > 0 && stat.size <= max && (await realpath(file)) === file,
    '文件越界、为空或不是普通文件',
  )
  const buf = await readFile(file)
  const text = buf.toString('utf8')
  assert(Buffer.from(text).equals(buf), '文件不是有效 UTF-8')
  return text
}
const raw = await regular(join(root, 'STUDIO_HOME.md'))
const doc = parseProjectHome(raw),
  id = doc.meta.project
const registry = JSON.parse(await regular(join(board, 'projects', 'registry.json')))
const entry = registry.projects.find((p) => p.id === id)
assert(
  entry &&
    !entry.archived &&
    entry.repo &&
    entry.repo === repo(root) &&
    (!doc.meta.repo || doc.meta.repo === entry.repo),
  '项目登记与源仓库不一致',
)
const hubRepo = repo(board)
assert(
  registry.projects.some((p) => p.repo === hubRepo && !p.archived),
  '请核对 Hub 来源',
)
assert.equal(git(board, 'rev-parse', '--show-toplevel'), board)
assert.equal(git(root, 'rev-parse', '--show-toplevel'), root)
const dest = join(board, 'projects', id),
  file = join(dest, 'STUDIO_HOME.md'),
  receiptPath = join(dest, 'STUDIO_HOME.receipt.json')
assert.equal(await realpath(dest), dest)
const sha256 = (s) => createHash('sha256').update(s).digest('hex')
const evidence = []
for (const ref of new Set([
  ...doc.paths,
  ...Array.from(raw.matchAll(/\]\(([^()\s]+)\)/g), (m) => m[1].replace(/^\.\//, '')),
])) {
  if (/^https:\/\//i.test(ref)) continue
  assert(
    !ref.startsWith('/') &&
      !ref.split('/').some((v) => !v || v.startsWith('.')) &&
      !ref.includes('\\'),
    '相对路径不合法',
  )
  const source = join(root, ref)
  const info = await lstat(source)
  assert(
    (await realpath(source)) === source && info.isFile() && info.size > 0,
    '缺少可核对的依据 ' + ref,
  )
  evidence.push(ref)
}
assert.deepEqual(doc.warnings, [], '请先处理依据缺失或验证状态冲突')
const readExisting = async (path) =>
  regular(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
const old = await readExisting(file),
  oldReceipt = await readExisting(receiptPath)
if (old) {
  const previous = parseProjectHome(old)
  assert.equal(previous.meta.project, id, '原有首页归属不匹配')
  assert(previous.meta.updated <= doc.meta.updated, '不能用更早的资料覆盖现有汇报')
}
if (oldReceipt)
  assert.equal(
    receiptSchema.parse(JSON.parse(oldReceipt)).sha256,
    sha256(old),
    '旧回执和原文不匹配',
  )
const sha = sha256(raw)
const revision = git(root, 'rev-parse', 'HEAD')
const published = git(root, 'branch', '-r', '--contains', revision)
  .split('\n')
  .some((v) => v.trim() === 'origin/main')
const matches =
  published &&
  ['STUDIO_HOME.md', ...evidence].every((path) => {
    const object = git(root, 'ls-tree', revision, '--', path).split(/\s+/)[2]
    return !!object && object === git(root, 'hash-object', '--no-filters', '--', path)
  })
const receipt = receiptSchema.parse({
  project: id,
  repo: entry.repo,
  sha256: sha,
  reportedAt: new Date().toISOString(),
  revision: matches ? revision : null,
  evidence,
})
console.log(
  id,
  doc.meta.updated,
  doc.work.length + ' 项',
  sha,
  receipt.revision ?? '未绑定公开版本',
  old === raw ? '内容一致' : '原文有更新',
)
if (flag === '--write') {
  assert.equal(git(board, 'branch', '--show-current'), 'main')
  assert.equal(
    git(board, 'rev-parse', 'HEAD'),
    git(board, 'rev-parse', 'origin/main'),
    '请先同步 Hub',
  )
  assert.equal(
    git(board, 'status', '--porcelain', '--', 'projects/registry.json', 'projects/' + id),
    '',
    '目标已有改动',
  )
  assert.equal(await regular(join(root, 'STUDIO_HOME.md')), raw)
  const write = async (target, text) => {
    const temp = join(dest, '.home-' + randomUUID())
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 })
    try {
      await rename(temp, target)
    } finally {
      await unlink(temp).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    }
  }
  const previous = oldReceipt && JSON.parse(oldReceipt)
  if (
    old !== raw ||
    !previous ||
    previous.revision !== receipt.revision ||
    JSON.stringify(previous.evidence) !== JSON.stringify(evidence)
  ) {
    assert.equal(await readExisting(file), old)
    assert.equal(await readExisting(receiptPath), oldReceipt)
    if (old !== raw) await write(file, raw)
    await write(receiptPath, JSON.stringify(receipt, null, 2) + '\n')
  }
  assert.equal(await regular(file), raw)
  assert.equal(JSON.parse(await regular(receiptPath)).sha256, sha)
  console.log('已回读本机 Hub 副本，尚未提交或推送。')
}
