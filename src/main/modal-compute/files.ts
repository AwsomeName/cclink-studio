import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { assertAgentTarget } from '../agent-core/tools/space-source-protection'
import { localFile } from '../colab-compute/files'
import { modalPath, type ModalRun } from '../../shared/modal-compute'

export type FileGuard = (path: string) => Promise<string>
const sensitive =
  /(?:^|\/)(?:credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|p12|key|pfx|kdbx))$/i

async function emptyDestination(root: string, output: string, check?: FileGuard) {
  const base = await realpath(root)
  const destination = join(base, modalPath.parse(output))
  // Check the projected destination before creating even its first parent.
  if (check && (await check(destination)) !== destination) throw Error('结果目录已变化')
  await assertAgentTarget(destination)
  let parent = base
  for (const part of output.split('/').slice(0, -1)) {
    parent = join(parent, part)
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

export async function withInputs<T>(
  root: string,
  job: ModalRun,
  check: FileGuard | undefined,
  run: (path: string) => Promise<T>,
) {
  const stage = await mkdtemp(join(tmpdir(), 'studio-modal-'))
  try {
    const base = await realpath(root)
    for (const path of new Set([job.script, ...(job.uploads ?? [])])) {
      const source = await localFile(root, path, false, check)
      if (relative(base, source) !== path || sensitive.test(path))
        throw Error('上传清单含链接或敏感文件，请移除')
      const dest = join(stage, path)
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(source, dest, constants.COPYFILE_EXCL)
    }
    await emptyDestination(root, job.output, check)
    return await run(stage)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function receiveResults(
  root: string,
  output: string,
  check: FileGuard | undefined,
  download: (stage: string) => Promise<string[]>,
) {
  const target = await emptyDestination(root, output, check)
  const stage = await mkdtemp(join(dirname(target), '.studio-modal-'))
  try {
    const files = await download(stage)
    for (const file of files) await localFile(stage, modalPath.parse(file))
    if ((await emptyDestination(root, output, check)) !== target)
      throw Error('下载期间项目目录已变化')
    await rename(stage, target)
    return files
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
