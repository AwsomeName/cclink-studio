import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, mkdir, rm, symlink, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ignoreCompanyData } from '../../shared/company-workspace/company-git'
import { inspectCompanyGit, saveCompanyGit } from './company-git'

let root: string
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8' })
const file = () => join(root, '.gitignore')
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'company-git-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('leaves non-repositories untouched', async () => {
  expect(await saveCompanyGit(root, ignoreCompanyData)).toBe(false)
  expect(await inspectCompanyGit(root)).toBeNull()
  await expect(readFile(file())).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(join(root, '.git', 'config'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('preserves BOM, CRLF, outside edits and tracked files, with real Git exclusions', async () => {
  git('init', '-q')
  await mkdir(join(root, '运营'))
  await writeFile(join(root, '运营', '旧稿'), 'x')
  git('add', '运营/旧稿')
  const prefix = '\ufeff# 我的规则\r\n*.cache'
  await writeFile(file(), prefix)
  expect(await saveCompanyGit(root, ignoreCompanyData)).toBe(true)
  const first = await readFile(file(), 'utf8')
  expect(first.startsWith(prefix + '\r\n')).toBe(true)
  expect(first).not.toMatch(/(?<!\r)\n/)
  expect(await saveCompanyGit(root, ignoreCompanyData)).toBe(false)
  expect(await saveCompanyGit(root, ignoreCompanyData, true)).toBe(false)
  expect(await readFile(file(), 'utf8')).toEqual(first)
  expect(await inspectCompanyGit(root)).toEqual({
    managed: true,
    ignored: ignoreCompanyData,
    tracked: true,
  })
  await appendFile(file(), 'extra\r\n')
  await writeFile(join(root, '.git/info/exclude'), '/.cclink-studio/*\n')
  const a = '.cclink-studio/company-workspace/company.sqlite',
    b = '.cclink-studio/company-accounts/originals/a',
    c = '运营/原稿/1.md'
  for (const [key, expected] of [
    ['operations', [a, b]],
    ['workspace', [b, c]],
    ['accounts', [a, c]],
  ] as const) {
    const policy = { ...ignoreCompanyData, [key]: false }
    await saveCompanyGit(root, policy)
    expect(git('check-ignore', '--no-index', '--', a, b, c).trim().split('\n')).toEqual(expected)
    expect((await inspectCompanyGit(root))?.ignored).toEqual(policy)
    expect((await readFile(file(), 'utf8')).startsWith(prefix + '\r\nextra\r\n')).toBe(true)
  }
  expect(git('ls-files').trim()).toBe('运营/旧稿')
})
it('refuses malformed blocks and symlink destinations', async () => {
  git('init', '-q')
  const other = join(root, 'other')
  await writeFile(other, '# BEGIN CCLink Studio company data\n')
  await symlink(other, file())
  await expect(saveCompanyGit(root, ignoreCompanyData)).rejects.toThrow('普通文件')
  await rm(file())
  await writeFile(file(), await readFile(other))
  await expect(saveCompanyGit(root, ignoreCompanyData)).rejects.toThrow('标记')
  expect(await readFile(file())).toEqual(await readFile(other))
})

it('R1 reports outside rules blocking database and manuscript releases', async () => {
  git('init', '-q')
  const original = '*.sqlite\n/运营/**\n'
  await writeFile(file(), original)
  await saveCompanyGit(root, { workspace: false, accounts: false, operations: false })
  const status = await inspectCompanyGit(root)
  expect(status?.conflicts).toEqual([
    '.cclink-studio/company-workspace/company.sqlite',
    '.cclink-studio/company-accounts/accounts.sqlite',
    '运营/原稿/cclink-git-check.md',
  ])
  expect((await readFile(file(), 'utf8')).startsWith(original)).toBe(true)
})
it('R1 treats an unavailable Git executable as inapplicable', async () => {
  const path = process.env.PATH
  try {
    process.env.PATH = root
    expect(await inspectCompanyGit(root)).toBeNull()
  } finally {
    process.env.PATH = path
  }
})
