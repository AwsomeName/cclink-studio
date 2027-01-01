import { constants, statSync, realpathSync, type BigIntStats } from 'node:fs'
import { copyFile, stat, lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, isAbsolute, resolve, sep } from 'node:path'
import { assertAgentTarget } from '../agent-core/tools/space-source-protection'

export type FileGuard = (path: string) => Promise<string>
function inside(dir: string, path: string) {
  const rel = relative(dir, path)
  return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export async function resolveComputeFile(
  deny: () => Error,
  root: string,
  input: string,
  output = false,
  check?: (path: string) => Promise<string>,
) {
  const requested = resolve(root, input)
  const base = await realpath(root).catch(() => {
    throw deny()
  })
  if (!inside(root, requested) && !inside(base, requested)) throw deny()
  // Resolve through the OS, including '..' inside nested symlink targets.
  const target = await (
    output
      ? realpath(dirname(requested)).then((parent) => join(parent, basename(requested)))
      : realpath(requested)
  ).catch(() => {
    throw deny()
  })
  if (!inside(base, target)) throw deny()
  if (check && (await check(target)) !== target) throw deny()
  if (output) await assertAgentTarget(target)
  const info = await lstat(target).catch((e) => {
    if (output && e.code === 'ENOENT') return null
    throw deny()
  })
  if (info && (!info.isFile() || info.nlink !== 1)) throw deny()
  return target
}

export function computeFiles({
  prefix,
  parse,
  sensitive,
  localFile,
}: {
  prefix: string
  parse: (path: string) => string
  sensitive: RegExp
  localFile: (root: string, input: string, output?: boolean, check?: FileGuard) => Promise<string>
}) {
  async function emptyDestination(
    root: string,
    output: string,
    check?: FileGuard,
    authorize?: () => void,
  ) {
    const base = await realpath(root)
    const destination = join(base, parse(output))
    // Check the projected destination before creating even its first parent.
    if (check && (await check(destination)) !== destination) throw Error('结果目录已变化')
    await assertAgentTarget(destination)
    let parent = base
    for (const part of output.split('/').slice(0, -1)) {
      parent = join(parent, part)
      authorize?.()
      await mkdir(parent, { mode: 0o700 }).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
      if ((await realpath(parent)) !== parent) throw Error('输出父目录不能包含符号链接')
    }
    const target = await localFile(base, output, true, check)
    if (target !== destination) throw Error('结果目录已变化')
    await lstat(target).then(
      () => {
        throw Error('结果路径已存在，请选择新目录')
      },
      (e) => {
        if (e.code !== 'ENOENT') throw e
      },
    )
    return target
  }

  async function withStage<T>(run: (stage: string) => Promise<T>) {
    const stage = await mkdtemp(join(tmpdir(), prefix))
    try {
      return await run(stage)
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }

  async function withInputs<T>(
    root: string,
    job: { script: string; uploads?: string[]; output: string },
    check: FileGuard | undefined,
    run: (path: string) => Promise<T>,
    stageFiles?: (stage: string, base: string) => Promise<void>,
    authorize?: () => void,
  ) {
    return withStage(async (stage) => {
      const base = await realpath(root)
      if (stageFiles) await stageFiles(stage, base)
      else
        for (const path of new Set([job.script, ...(job.uploads ?? [])])) {
          const source = await localFile(root, parse(path), false, check)
          if (relative(base, source) !== path || sensitive.test(path))
            throw Error('上传清单含链接或敏感文件，请移除')
          const dest = join(stage, path)
          await mkdir(dirname(dest), { recursive: true })
          await copyFile(source, dest, constants.COPYFILE_EXCL)
        }
      await emptyDestination(root, job.output, check, authorize)
      return await run(stage)
    })
  }

  async function receiveResults(
    root: string,
    output: string,
    check: FileGuard | undefined,
    download: (stage: string) => Promise<string[]>,
    publish: (stage: string, target: string) => Promise<void> = rename,
    authorize?: () => void,
  ) {
    const target = await emptyDestination(root, output, check, authorize)
    authorize?.()
    const stage = await mkdtemp(join(dirname(target), '.' + prefix))
    const original = await directoryId(stage)
    try {
      const files = await download(stage)
      for (const file of files) await localFile(stage, parse(file))
      if ((await emptyDestination(root, output, check, authorize)) !== target)
        throw Error('下载期间项目目录已变化')
      await publish(stage, target)
      return files
    } finally {
      if ((await directoryId(stage).catch(() => null)) === original)
        await rm(stage, { recursive: true, force: true })
    }
  }

  return { withStage, withInputs, receiveResults, emptyDestination }
}

function identity(path: string, info: BigIntStats) {
  if (!info.isDirectory()) throw Error('本地项目不可用')
  return [path, info.dev, info.ino].join(':')
}
export function directoryIdSync(root: string) {
  return identity(realpathSync(root), statSync(root, { bigint: true }))
}
export async function directoryId(root: string) {
  const info = await stat(root, { bigint: true })
  return identity(await realpath(root), info)
}
export function overlapsOutput(left: string, right: string) {
  const fold = (path: string) => path.normalize('NFC').toLowerCase() + '/'
  const a = fold(left),
    b = fold(right)
  return a.startsWith(b) || b.startsWith(a)
}
