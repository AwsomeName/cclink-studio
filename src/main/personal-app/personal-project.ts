import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  readFile,
  writeFile,
  rename,
  unlink,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { GitExecutor } from '../git-backup/git-executor'
import type { FileService } from '../fs/file-service'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const maxData = 1024 * 1024
export const sourceDirectory = '应用'
const dataDirectory = '应用数据'
const dataFile = '个人应用.json'
export class ProjectProblem extends Error {}
export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}
async function info(file: string) {
  try {
    return await lstat(file)
  } catch (err) {
    if (missing(err)) return null
    throw err
  }
}

export async function checkGit(
  root: string,
  git = new GitExecutor({ isolatedConfig: true, timeoutMs: 4000 }),
) {
  const meta = await info(join(root, '.git'))
  if (meta?.isSymbolicLink()) return { git: false, canInit: false, error: 'Git 目录不能是链接' }
  try {
    const { stdout } = await git.run(root, ['rev-parse', '--show-toplevel'])
    if (meta && (await realpath(stdout.trim())) === root) return { git: true, canInit: false }
    return {
      git: false,
      canInit: false,
      error: '请为个人空间使用独立 Git 仓库，不能沿用上级目录的仓库',
    }
  } catch {
    if (meta)
      return { git: false, canInit: false, error: '当前 Git 仓库不可用，请检查仓库和 Git 安装' }
    if (!(await git.detect()).available)
      return { git: false, canInit: false, error: '请先安装 Git' }
    for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) {
      if (await info(join(dir, '.git')))
        return { git: false, canInit: false, error: '个人空间位于其他 Git 仓库内' }
    }
    return { git: false, canInit: true, error: '请先启用 Git' }
  }
}

export async function initGit(root: string) {
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 5000 })
  if (!(await checkGit(root, git)).canInit)
    throw new ProjectProblem('请重新检查个人空间的 Git 状态')
  await git.run(root, ['init', '--initial-branch=main', '--template='])
}

export async function directory(root: string, name: string, create = false) {
  const path = join(root, name)
  if (create)
    await mkdir(path).catch((err) => {
      if (err.code !== 'EEXIST') throw err
    })
  const stat = await info(path)
  if (!stat) return null
  if (!stat.isDirectory() || (await realpath(path)) !== path)
    throw new ProjectProblem(name + ' 必须是个人空间内的普通目录')
  return path
}
export async function safeRead(path: string, limit: number) {
  const stat = await info(path)
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || (await realpath(path)) !== path)
    throw new ProjectProblem('文件超限或存在不支持的链接')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const actual = await file.stat()
    if (
      !actual.isFile() ||
      actual.ino !== stat.ino ||
      actual.dev !== stat.dev ||
      actual.size > limit
    )
      throw new ProjectProblem('读取时文件已改变')
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}

export async function hasApp(root: string) {
  const dir = await directory(root, sourceDirectory)
  if (!dir) return false
  const names = await readdir(dir)
  if (!names.some((name) => name !== '前端')) return false
  if (!names.includes('App.tsx'))
    throw new ProjectProblem('应用目录已有内容，缺少 App.tsx。已保留原文件，请先整理。')
  return true
}
export async function seed(root: string, templates: string, views?: string) {
  if (await hasApp(root)) return
  const dir = await directory(root, sourceDirectory, true)
  if (!dir) throw new ProjectProblem('无法创建应用目录')
  await addViews(root, templates, views)
  for (const name of ['README.md', 'style.css', 'App.tsx']) {
    const content = await readFile(join(templates, name), 'utf8')
    if ((await realpath(dir)) !== dir) throw new ProjectProblem('应用目录已变化')
    await writeFile(join(dir, name), content, { flag: 'wx', mode: 0o600 })
  }
}

export async function addViews(
  root: string,
  templates: string,
  src = join(templates, 'space-views'),
) {
  const app = await directory(root, sourceDirectory)
  if (!app) throw new ProjectProblem('应用目录已变化')
  const path = join(app, 'space-views')
  if (await info(path)) throw new ProjectProblem('已有业务源码，保留原文件')
  const names = await readdir(src)
  await mkdir(path, { mode: 0o700 })
  for (const name of names.sort()) {
    const content = await readFile(join(src, name), 'utf8')
    if ((await realpath(path)) !== path) throw new ProjectProblem('应用目录已变化')
    await writeFile(join(path, name), content, { flag: 'wx', mode: 0o600 })
  }
}

export async function sources(root: string) {
  const dir = await directory(root, sourceDirectory)
  if (!dir) throw new ProjectProblem('未找到应用目录')
  return readSourceTree(dir)
}
export async function readSourceTree(dir: string) {
  const files: Record<string, string> = {}
  let total = 0
  const views = await directory(dir, 'space-views')
  const entries = [
    ...(await readdir(dir)),
    ...(views ? (await readdir(views)).map((n) => 'space-views/' + n) : []),
  ]
    .filter((n) => /\.(tsx?|css)$/.test(n))
    .sort()
  if (!entries.includes('App.tsx')) throw new ProjectProblem('缺少应用/App.tsx')
  if (entries.length > 64) throw new ProjectProblem('应用超过 64 个源码文件')
  for (const name of entries) {
    if (!/^(?:space-views\/)?[\p{L}\d_-]{1,96}\.(tsx?|css)$/u.test(name))
      throw new ProjectProblem('只支持应用和 space-views 下的 TS、TSX 和 CSS')
    const text = await safeRead(join(dir, name), 512 * 1024)
    if (text === null) throw new ProjectProblem('源码发生变化，请重新预览')
    total += Buffer.byteLength(text)
    if (total > 2 * 1024 * 1024) throw new ProjectProblem('源码超过 2 MB')
    files[name] = text
  }
  return { files, digest: digest(JSON.stringify(files)) }
}

export async function readData(root: string) {
  const dir = await directory(root, dataDirectory)
  const text = dir ? await safeRead(join(dir, dataFile), maxData) : null
  if (text === null) return { value: null, hash: null }
  try {
    const record = JSON.parse(text)
    if (record?.format === 'personal-app/1' && Object.hasOwn(record, 'data'))
      return { value: record.data, hash: digest(text) }
  } catch {
    /* never replace an unknown file */
  }
  throw new ProjectProblem('应用数据格式不兼容，已保留原文件')
}

export async function saveData(
  root: string,
  hash: string | null,
  value: unknown,
  files: FileService,
  active: () => boolean,
) {
  const content = JSON.stringify({ format: 'personal-app/1', data: value }, null, 2) + '\n'
  if (Buffer.byteLength(content) > maxData) throw new ProjectProblem('资料超过 1 MB')
  const dir = await directory(root, dataDirectory, true)
  if (!dir || (await readData(root)).hash !== hash)
    throw new ProjectProblem('资料已被修改，请重新打开后再编辑')
  if (!active()) throw new ProjectProblem('个人空间已切换')
  const result = await files.saveTextDocument({
    filePath: join(dir, dataFile),
    content,
    expectedHash: hash,
  })
  if (result.status !== 'saved') throw new ProjectProblem('保存冲突，请重新打开后再编辑')
  return result.snapshot.hash
}

// Only the approved digest lives on this device. Never save a copy of user code here.
export class AppChoice {
  constructor(private base: string) {}
  private path(id: string) {
    return join(this.base, digest(id) + '.txt')
  }
  async read(id: string) {
    try {
      return (await readFile(this.path(id), 'utf8')).trim()
    } catch (err) {
      if (missing(err)) return ''
      throw err
    }
  }
  async set(id: string, hash: string) {
    const file = this.path(id)
    if (!hash) {
      await unlink(file).catch((err) => {
        if (!missing(err)) throw err
      })
      return
    }
    await mkdir(this.base, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + randomUUID()
    try {
      await writeFile(tmp, hash, { flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
}
