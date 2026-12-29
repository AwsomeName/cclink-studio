import type { BigIntStats } from 'node:fs'
import { randomUUID } from 'node:crypto'
import {
  link,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { FileRelocationJournalMove } from './file-relocation-journal'
import { isEnoent, readRegularTextStrict, resolveSafeSubdir } from './product-fs-guard'

const pending = 'pending-change.yaml'
const pathSchema = z
  .string()
  .refine(
    (path) =>
      path.startsWith('product/') &&
      !path.includes('\\') &&
      path.split('/').every((part) => part && part !== '.' && part !== '..' && part !== pending),
  )
const journalSchema = z.object({
  version: z.literal(1),
  operationId: z.string().uuid(),
  moves: z
    .array(
      z.object({
        sourcePath: pathSchema,
        targetPath: pathSchema,
        identity: z.string().min(1),
      }),
    )
    .min(1),
})
type Move = FileRelocationJournalMove & { identity: string }

function identityOf(info: BigIntStats) {
  return [
    info.dev,
    info.ino,
    info.birthtimeNs,
    ...(info.isFile() ? [info.size, info.mtimeNs] : []),
  ].join('-')
}

// 日志来自不可信工作空间。正向执行和回退都重新校验每一级目录及末级实体。
async function inspect(workspace: string, path: string) {
  const parts = pathSchema.parse(path).split('/')
  const name = parts.pop()!
  const dir = await resolveSafeSubdir(workspace, parts, false)
  if (!dir) return null
  const info = await lstat(join(dir, name), { bigint: true }).catch((error) => {
    if (isEnoent(error)) return null
    throw error
  })
  if (!info) return null
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()))
    throw Error(path + ' 是符号链接或特殊文件')
  return {
    identity: identityOf(info),
    directory: info.isDirectory(),
    mode: Number(info.mode & 0o777n),
  }
}

async function relocate(workspace: string, move: Move, reverse: boolean, current: () => void) {
  const from = reverse ? move.targetPath : move.sourcePath
  const to = reverse ? move.sourcePath : move.targetPath
  const dest = await inspect(workspace, to)
  const source = await inspect(workspace, from)
  if (reverse && dest?.identity === move.identity) {
    // 文件使用排他硬链接发布。两端同时存在表示在 link 与 unlink 之间中断。
    if (source?.identity === move.identity && !source.directory && from !== to) {
      current()
      await unlink(join(workspace, from))
    }
    return
  }
  if (source?.identity !== move.identity) throw Error('文件已变更，停止操作，请核对 ' + from)
  if (dest) throw Error('目标已存在，拒绝覆盖 ' + to)
  if (!(await resolveSafeSubdir(workspace, dirname(to).split('/'), false)))
    throw Error('目标目录已变化')
  if (
    reverse &&
    source.directory &&
    to.startsWith('product/.change-') &&
    (await readdir(join(workspace, from))).length
  )
    throw Error('目录有新增内容，请先核对 ' + from)
  current()
  if (source.directory) await rename(join(workspace, from), join(workspace, to))
  else {
    await link(join(workspace, from), join(workspace, to))
    await unlink(join(workspace, from))
  }
}

export async function rollbackProductChange(workspace: string, current: () => void) {
  const raw = await readRegularTextStrict(workspace, ['product'], pending)
  if (!raw) throw Error('没有可恢复的目录变更')
  // JSON 是 YAML 的子集，严格限制为本服务生成的日志格式。
  const { moves, operationId } = journalSchema.parse(JSON.parse(raw))
  const stage = 'product/.change-' + operationId
  const intent = await inspect(workspace, stage + '/intent')
  const info = await lstat(join(workspace, 'product', pending), { bigint: true })
  if (!intent || intent.identity !== identityOf(info))
    throw Error('恢复日志与暂存目录不匹配，已停止回退')
  for (const move of moves.reverse()) await relocate(workspace, move, true, current)
  current()
  await unlink(join(workspace, 'product', pending))
  // 只回收回退到暂存区的本次新文件，绝不递归删除工作空间日志指定的路径。
  await cleanupStage(
    workspace,
    operationId,
    moves.map((m) => m.sourcePath),
  )
}

async function cleanupStage(workspace: string, id: string, paths: string[]) {
  const stage = 'product/.change-' + id
  for (const path of paths) {
    if (!path.startsWith(stage + '/') || !/^\d+$/.test(path.slice(stage.length + 1))) continue
    const entry = await inspect(workspace, path)
    if (entry) await (entry.directory ? rmdir : unlink)(join(workspace, path))
  }
  if (await inspect(workspace, stage + '/intent')) await unlink(join(workspace, stage, 'intent'))
  await rmdir(join(workspace, stage))
}

/** 迁移日志的可逆移动序列。提交点是移除 pending；中断时按文件身份逆序回退。 */
export class ProductTreeChange {
  private readonly id = randomUUID()
  private readonly stage = 'product/.change-' + this.id
  private readonly moves: Move[] = []
  private readonly dirs = new Set(['product'])
  private readonly staged: string[] = []
  private readonly targets = new Set<string>()

  constructor(
    private workspace: string,
    private current: () => void,
  ) {}

  async revision(path: string) {
    return (await inspect(this.workspace, path))?.identity
  }

  async exists(path: string) {
    return !!(await inspect(this.workspace, path))
  }

  async directory(path: string, exclusive = false): Promise<void> {
    if (this.dirs.has(path)) return
    const entry = await inspect(this.workspace, path)
    if (entry && (!entry.directory || exclusive)) throw Error('目标已存在 ' + path)
    if (!entry) {
      await this.directory(dirname(path))
      const temp = await this.temp()
      await mkdir(join(this.workspace, temp))
      await this.move(temp, path)
    }
    this.dirs.add(path)
  }

  private async temp() {
    if (!(await resolveSafeSubdir(this.workspace, this.stage.split('/'), false)))
      throw Error('暂存路径已变化')
    this.current()
    const path = this.stage + '/' + this.staged.length
    this.staged.push(path)
    return path
  }

  async write(path: string, content: string | Uint8Array, oldPath?: string, revision?: string) {
    await this.directory(dirname(path))
    let mode = 0o600
    if (oldPath) {
      const old = await inspect(this.workspace, oldPath)
      if (!old || old.directory || old.identity !== revision) throw Error('原文件已变化 ' + oldPath)
      mode = old.mode
      const backup = await this.temp()
      await this.move(oldPath, backup)
      if (this.moves.at(-1)?.identity !== revision) throw Error('原文件已变化 ' + oldPath)
    }
    const temp = await this.temp()
    await writeFile(join(this.workspace, temp), content, { flag: 'wx', mode })
    await this.move(temp, path, path === oldPath)
  }

  async move(sourcePath: string, targetPath: string, replacing = false) {
    const source = await inspect(this.workspace, sourcePath)
    if (!source) throw Error('原位置不存在 ' + sourcePath)
    if (this.targets.has(targetPath) || (!replacing && (await this.exists(targetPath))))
      throw Error('目标已存在 ' + targetPath)
    await this.directory(dirname(targetPath))
    this.targets.add(targetPath)
    this.moves.push({ sourcePath, targetPath, identity: source.identity })
  }

  async archive(path: string) {
    if (await this.exists(path))
      await this.move(path, 'product/.removed-' + this.id + '/' + path.slice(8))
  }

  async run(plan: () => Promise<void>) {
    const root = join(this.workspace, 'product')
    const journal = join(root, pending)
    if ((await realpath(root)) !== root) throw Error('产品路径已变化')
    this.current()
    await mkdir(join(this.workspace, this.stage), { mode: 0o700 })
    this.dirs.add(this.stage)
    let published = false
    try {
      await plan()
      if (!this.moves.length) return
      const data = journalSchema.parse({ version: 1, operationId: this.id, moves: this.moves })
      if (!(await resolveSafeSubdir(this.workspace, this.stage.split('/'), false)))
        throw Error('暂存路径已变化')
      const prepared = this.stage + '/intent'
      this.current()
      await writeFile(join(this.workspace, prepared), JSON.stringify(data), {
        flag: 'wx',
        mode: 0o600,
      })
      this.current()
      await link(join(this.workspace, prepared), journal)
      published = true
      for (const move of this.moves) await relocate(this.workspace, move, false, this.current)
      this.current()
      await unlink(journal)
      published = false
    } catch (error) {
      if (published) {
        this.current()
        await rollbackProductChange(this.workspace, this.current)
      }
      throw error
    } finally {
      if (!published) await cleanupStage(this.workspace, this.id, this.staged)
    }
  }
}
