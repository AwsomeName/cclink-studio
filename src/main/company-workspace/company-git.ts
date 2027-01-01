import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CompanyGitPolicy, CompanyGitStatus } from '../../shared/company-workspace/company-git'

const begin = '# BEGIN CCLink Studio company data'
const end = '# END CCLink Studio company data'
const workspace = '.cclink-studio/company-workspace/'
const accounts = '.cclink-studio/company-accounts/'
const operations = '运营/'
const directories = [workspace, accounts, operations]

async function git(root: string, args: string[], allowNoMatch = false) {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }
  for (const key of Object.keys(env))
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$/.test(key)) delete env[key]
  try {
    return (
      await promisify(execFile)(
        'git',
        ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', ...args],
        { cwd: root, env, timeout: 5000 },
      )
    ).stdout
  } catch (error) {
    const failure = error as { code?: number | string; stderr?: string }
    if (allowNoMatch && failure.code === 1) return ''
    if (
      args[0] === 'rev-parse' &&
      (failure.code === 'ENOENT' ||
        failure.code === 'EACCES' ||
        failure.stderr?.includes('not a git repository'))
    )
      return ''
    throw Error('Git 检查失败，请检查仓库和目录权限')
  }
}

// Parse only ASCII delimiters. Keep every byte outside our block, including a UTF-8 BOM.
async function readIgnore(root: string) {
  const file = join(root, '.gitignore')
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (info && !info.isFile()) throw Error('.gitignore 必须是普通文件')
  const bytes = info ? await readFile(file) : Buffer.alloc(0)
  if (bytes.includes(0)) throw Error('.gitignore 包含空字节，请先转换为 Git 支持的文本编码')
  const offset = bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])) ? 3 : 0
  const text = bytes.toString('latin1', offset)
  const markers = [...text.matchAll(/^# (BEGIN|END) CCLink Studio company data(?:\r?\n|$)/gm)]
  if (
    markers.length &&
    (markers.length !== 2 || markers[0][1] !== 'BEGIN' || markers[1][1] !== 'END')
  )
    throw Error('公司 Git 隔离标记重复或不完整，请检查 .gitignore')
  const outside = markers.length
    ? text.slice(0, markers[0].index) + text.slice(markers[1].index! + markers[1][0].length)
    : text
  return {
    file,
    info,
    bytes,
    managed: !!markers.length,
    block: markers.length
      ? Buffer.from(text.slice(markers[0].index, markers[1].index), 'latin1')
          .toString()
          .split(/\r?\n/)
      : [],
    outside,
    bom: bytes.subarray(0, offset),
    eol: text.match(/\r?\n/)?.[0] ?? '\n',
  }
}

async function inGit(root: string) {
  if ((await git(root, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true') return true
  const marker = await lstat(join(root, '.git')).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (marker) throw Error('无法检查 Git 仓库，请检查 Git 安装与目录权限')
  return false
}

export async function inspectCompanyGit(root: string): Promise<CompanyGitStatus | null> {
  if (!(await inGit(root))) return null
  const { managed, block } = await readIgnore(root)
  const paths = directories.map((path) => path + 'cclink-git-check')
  const samples = [
    [workspace + 'company.sqlite'],
    [accounts + 'accounts.sqlite', accounts + 'originals/cclink-git-check.pdf'],
    [operations + '原稿/cclink-git-check.md'],
  ]
  const ignored = new Set(
    (
      await git(root, ['check-ignore', '--no-index', '--', ...paths, ...samples.flat()], true)
    ).split('\n'),
  )
  // A later file-specific pattern can still exclude a released directory's contents.
  const conflicts = samples.flatMap((files, i) =>
    block.includes('!/' + directories[i]) || !ignored.has(paths[i])
      ? files.filter((file) => ignored.has(file))
      : [],
  )
  const tracked = await git(root, ['ls-files', '-z', '--', ...directories])
  return {
    managed,
    ...(conflicts.length ? { conflicts } : {}),
    ignored: {
      workspace: ignored.has(paths[0]),
      accounts: ignored.has(paths[1]),
      operations: ignored.has(paths[2]),
    },
    tracked: !!tracked,
  }
}

export async function saveCompanyGit(
  root: string,
  policy: CompanyGitPolicy,
  onlyIfUnmanaged = false,
) {
  if (!(await inGit(root))) return false
  const { file, info, bytes, outside, bom, eol, managed } = await readIgnore(root)
  if (onlyIfUnmanaged && managed) return false
  // .git/info/exclude already ignores /.cclink-studio/*. Reopen the parent, then
  // keep unrelated Studio state private even when one database is explicitly shared.
  const rules =
    policy.workspace && policy.accounts
      ? ['/.cclink-studio/']
      : [
          '!/.cclink-studio/',
          '/.cclink-studio/*',
          (policy.workspace ? '' : '!') + '/' + workspace,
          (policy.accounts ? '' : '!') + '/' + accounts,
        ]
  rules.push((policy.operations ? '' : '!') + '/' + operations)
  const prefix = outside && !outside.endsWith('\n') ? outside + eol : outside
  const next = Buffer.concat([
    bom,
    Buffer.from(prefix, 'latin1'),
    Buffer.from([begin, ...rules, end, ''].join(eol)),
  ])
  if (next.equals(bytes)) return false
  if (!info) {
    await writeFile(file, next, { flag: 'wx' })
    return true
  }
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, next, { mode: info.mode, flag: 'wx' })
    if (!(await readIgnore(root)).bytes.equals(bytes))
      throw Error('.gitignore 已改变，请刷新后重试')
    await rename(temp, file)
    return true
  } finally {
    await rm(temp, { force: true })
  }
}
