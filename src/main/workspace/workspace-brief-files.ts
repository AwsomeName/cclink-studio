import { privateBriefRules } from './workspace-brief-ignore'
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, renameSync, unlinkSync } from 'node:fs'
import {
  copyFile,
  readFile,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  link,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  workspaceBriefPath as path,
  workspaceBriefSchema,
  type WorkspaceBriefSnapshot,
  type SaveBrief,
} from '../../shared/workspace-brief'
import { GitExecutor } from '../git-backup/git-executor'

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
async function metadata(root: string) {
  const info = await lstat(dirname(join(root, path)))
  if (!info.isDirectory()) throw Error('项目说明目录不可用')
}
class UnmergedBrief extends Error {}
async function gitMode(root: string, synced: boolean): Promise<WorkspaceBriefSnapshot['gitMode']> {
  let dir = root
  while (true) {
    try {
      await lstat(join(dir, '.git'))
      break
    } catch (e) {
      if (!missing(e)) throw e
    }
    if (dirname(dir) === dir) return 'non-git'
    dir = dirname(dir)
  }
  const tracked = await new GitExecutor().run(root, ['ls-files', '--stage', '-z', '--', path])
  if (tracked.stdout.split('\0').some((entry) => /^\d+ [0-9a-f]+ [123]\t/.test(entry)))
    throw new UnmergedBrief()
  if (synced) return 'project-sync'
  return tracked.stdout ? 'git-tracked' : 'git-local'
}

export async function readBrief(root: string, synced = false): Promise<WorkspaceBriefSnapshot> {
  const result: WorkspaceBriefSnapshot = {
    workspaceKey: root,
    brief: null,
    resolvedPaths: Object.create(null),
    revision: null,
    gitMode: 'non-git',
    status: 'missing',
  }
  try {
    result.gitMode = await gitMode(root, synced)
    await metadata(root)
    const file = join(root, path)
    const info = await lstat(file)
    if (!info.isFile() || info.size > 16384) return { ...result, status: 'invalid' }
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    let bytes: Buffer
    try {
      const buffer = Buffer.alloc(16385)
      const { bytesRead } = await fd.read(buffer)
      if (bytesRead > 16384) return { ...result, status: 'invalid' }
      bytes = buffer.subarray(0, bytesRead)
    } finally {
      await fd.close()
    }
    result.revision = revision(bytes)
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      result.brief = workspaceBriefSchema.parse(JSON.parse(text))
    } catch {
      return { ...result, status: 'invalid' }
    }
    for (const { value } of result.brief.facts) {
      for (const part of value.split(/\s+·\s+/)) {
        if (
          isAbsolute(part) ||
          part.split(/[\\/]/).includes('..') ||
          /^(?:\w+:|\x60|\$ )/.test(part)
        )
          continue
        const target = resolve(root, part)
        const canonical = await realpath(target).catch(() => null)
        if (!canonical || canonical !== target || !relative(root, target)) continue
        const stat = await lstat(target).catch(() => null)
        if (stat?.isDirectory() || stat?.isFile())
          result.resolvedPaths[part] = stat.isDirectory() ? 'dir' : 'file'
      }
    }
    return { ...result, status: 'saved' }
  } catch (e) {
    if (e instanceof UnmergedBrief) return { ...result, status: 'invalid' }
    return missing(e)
      ? result
      : { ...result, status: 'unavailable', error: '无法读取项目说明或 Git 状态，请检查访问权限。' }
  }
}

async function ensurePrivate(root: string, copies: string[]) {
  const git = new GitExecutor()
  const privatePaths = [path, ...copies]
  const allIgnored = async () => {
    const result = await git
      .run(root, ['check-ignore', '--no-index', '--', ...privatePaths])
      .catch(() => null)
    return result?.stdout.split('\n').filter(Boolean).length === privatePaths.length
  }
  if (await allIgnored()) return
  const prefix = (await git.run(root, ['rev-parse', '--show-prefix'])).stdout.replace(/\n$/, '')
  if (/[\r\n]/.test(prefix)) throw Error('项目路径含换行符，无法写入 Git 忽略规则')
  const pattern = '/' + prefix.replace(/[\\*?[\]]/g, '\\$&') + path
  const common = (await git.run(root, ['rev-parse', '--git-common-dir'])).stdout.trim()
  const exclude = resolve(root, common, 'info', 'exclude')
  const handle = await open(
    exclude,
    constants.O_APPEND | constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  )
  try {
    const rules = new Set((await handle.readFile('utf8')).split(/\r?\n/))
    const missingRules = [pattern, pattern + '.*'].filter((rule) => !rules.has(rule))
    if (missingRules.length) await handle.writeFile('\n' + missingRules.join('\n') + '\n')
  } finally {
    await handle.close()
  }
  if (!(await allIgnored())) throw Error('仓库忽略规则未排除项目说明，尚未保存')
}

function revision(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

const conflict = () => Error('原说明不可写或已变更，请重新加载')

async function withLockedIndex(
  root: string,
  action: (git: GitExecutor, publish: () => Promise<void>) => Promise<void>,
) {
  const location = await new GitExecutor().run(root, ['rev-parse', '--git-path', 'index'])
  const index = resolve(root, location.stdout.replace(/\n$/, ''))
  const lock = index + '.lock'
  const temporary = index + '.' + randomUUID()
  const handle = await open(lock, 'wx', 0o600)
  try {
    await copyFile(index, temporary).catch((error) => {
      if (!missing(error)) throw error
    })
    await action(new GitExecutor({ indexFile: temporary }), () => rename(temporary, index))
  } finally {
    await handle.close()
    await unlink(temporary).catch((error) => {
      if (!missing(error)) throw error
    })
    await unlink(lock)
  }
}

// Return false only when this filesystem cannot create the link.
async function tryLink(source: string, destination: string) {
  try {
    await link(source, destination)
    return true
  } catch (error) {
    if (
      !['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes(
        (error as NodeJS.ErrnoException).code ?? '',
      )
    )
      throw error
    return false
  }
}

async function linkOrCopy(source: string, destination: string) {
  if (await tryLink(source, destination)) return true
  await copyFile(source, destination, constants.COPYFILE_EXCL)
  return false
}

export async function writeBrief(root: string, input: SaveBrief, synced = false) {
  const value = workspaceBriefSchema.parse(input.brief)
  const before = await readBrief(root, synced)
  if (['saved', 'missing'].includes(before.status) && before.gitMode !== input.expectedGitMode)
    throw Error('项目说明存储方式已变更，请重新加载并确认同步方式后保存')
  if (!['saved', 'missing'].includes(before.status) || before.revision !== input.revision)
    throw conflict()
  const manual = before.gitMode === 'git-local' || before.gitMode === 'git-tracked'
  const remove = !value.summary && !value.facts.length && !(manual && input.tracked) && !synced
  const file = join(root, path)
  const temp = file + '.' + randomUUID() + '.tmp'
  const backup = temp + '.original'
  const text = JSON.stringify(value, null, 2) + '\n'
  async function persist(git?: GitExecutor, publish?: () => Promise<void>) {
    if ((await gitMode(root, synced)) !== before.gitMode) throw conflict()
    if (manual && !input.tracked)
      await ensurePrivate(root, [relative(root, temp), relative(root, backup)])
    if (before.gitMode === 'git-tracked' && !input.tracked)
      await git!.run(root, ['rm', '--cached', '--', path])
    if (remove && before.status === 'missing') {
      if (await exists(file)) throw conflict()
      if (before.gitMode === 'git-tracked') await publish!()
      return
    }
    await mkdir(dirname(file), { recursive: true })
    await metadata(root)
    if (before.gitMode === 'non-git' && !remove) await privateBriefRules(root, 'install')
    let replacementInode: bigint | undefined
    let previousMtime: bigint | undefined
    let captured = false
    let installed = false
    try {
      if (!remove) {
        const fd = await open(temp, 'wx', 0o600)
        try {
          await fd.writeFile(text)
          await fd.sync()
          replacementInode = (await fd.stat({ bigint: true })).ino
        } finally {
          await fd.close()
        }
      }
      if (before.status === 'saved') {
        // Keep the old inode for rollback. Check its identity and contents immediately
        // before the atomic replacement, without yielding between stat and rename/unlink.
        const source = await lstat(file, { bigint: true })
        if (!source.isFile() || source.size > 16384n) throw conflict()
        const linked = await linkOrCopy(file, backup)
        captured = true
        const prior = await lstat(backup, { bigint: true })
        if (!prior.isFile() || prior.size > 16384n) throw conflict()
        const capturedBytes = await readFile(backup)
        if (revision(capturedBytes) !== input.revision) throw conflict()
        previousMtime = prior.mtimeNs
        const current = lstatSync(file, { bigint: true })
        const expected = linked ? prior : source
        if (
          expected.dev !== current.dev ||
          expected.ino !== current.ino ||
          expected.ctimeNs !== current.ctimeNs
        )
          throw conflict()
        const replace = () => {
          if (remove) unlinkSync(file)
          else renameSync(temp, file)
        }
        if (linked) replace()
        else if (!(await sameInstalledFile(file, source.ino, capturedBytes, replace)))
          throw conflict()
        installed = true
      } else if (!remove) {
        if (!(await tryLink(temp, file))) {
          // Reserve the name without clobbering a competing first save, then
          // install the fully written temp only while our empty file still exists.
          const reservation = await open(file, 'wx', 0o600)
          const identity = await reservation.stat({ bigint: true })
          try {
            if (!(await sameInstalledFile(file, identity.ino, '', () => renameSync(temp, file))))
              throw conflict()
          } catch (error) {
            await sameInstalledFile(file, identity.ino, '', () => unlinkSync(file))
            throw error
          } finally {
            await reservation.close()
          }
        }
        installed = true
      }
      if (manual && input.tracked) await git!.run(root, ['add', '-f', '--', path])
      if (installed && !remove && !(await sameInstalledFile(file, replacementInode, text)))
        throw conflict()
      if (remove && (await exists(file))) throw conflict()
      if (captured && (await lstat(backup, { bigint: true })).mtimeNs !== previousMtime)
        throw conflict()
      if (git && (input.tracked || before.gitMode === 'git-tracked')) await publish!()
    } catch (error) {
      if (installed && !remove)
        await sameInstalledFile(file, replacementInode, text, () => {
          if (captured) {
            renameSync(backup, file)
            captured = false
          } else unlinkSync(file)
        })
      if (captured && installed) {
        // Never overwrite an external replacement while restoring a failed save.
        await linkOrCopy(backup, file).catch((reason) => {
          if (reason.code !== 'EEXIST') throw reason
        })
      }
      throw error
    } finally {
      if (captured) await unlink(backup)
      if (!remove)
        await unlink(temp).catch((error) => {
          if (!missing(error)) throw error
        })
    }
  }
  if (manual) await withLockedIndex(root, persist)
  else await persist()
  return readBrief(root, synced)
}

async function exists(file: string) {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}

async function sameInstalledFile(
  file: string,
  inode: bigint | undefined,
  text: string | Buffer,
  onMatch?: () => void,
) {
  const fd = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null)
  if (!fd) return false
  try {
    const stat = await fd.stat({ bigint: true })
    if (!stat.isFile() || stat.ino !== inode || stat.size !== BigInt(Buffer.byteLength(text)))
      return false
    const buffer = Buffer.alloc(Buffer.byteLength(text) + 1)
    const { bytesRead } = await fd.read(buffer)
    if (!buffer.subarray(0, bytesRead).equals(Buffer.from(text))) return false
    const current = lstatSync(file, { bigint: true, throwIfNoEntry: false })
    if (current?.dev !== stat.dev || current.ino !== inode || current.ctimeNs !== stat.ctimeNs)
      return false
    onMatch?.()
    return true
  } finally {
    await fd.close()
  }
}
