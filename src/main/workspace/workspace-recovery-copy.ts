import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function exists(path: string, directory: boolean) {
  const stat = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (!stat) return false
  if (directory ? !stat.isDirectory() : !stat.isFile())
    throw Error('工作空间恢复来源或副本类型无效')
  return true
}

// Conversation bodies can exceed the IPC size limit. Compare the exact files,
// including .bak, without parsing messages or buffering the directory in memory.
async function inventory(directory: string) {
  if (!(await exists(directory, true))) return null
  const files = []
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name)
    if (!(await exists(path, false))) throw Error('会话文件已变化，已保留原件')
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    files.push({ name, digest: hash.digest('hex') })
  }
  return files
}

/** The index alone cannot identify the backup: messages are stored separately. */
export async function preserveWorkspaceRecoveryCopy(
  parent: string,
  id: string,
  raw: string,
  bodies: string,
) {
  const files = await inventory(bodies)
  const manifest = JSON.stringify(files)
  const digest = createHash('sha256').update(raw).update('\0').update(manifest).digest('hex')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  await exists(parent, true)
  const target = join(parent, id + '-' + digest)
  async function verify(root: string) {
    const index = join(root, 'snapshot.json')
    if (
      !(await exists(index, false)) ||
      (await readFile(index, 'utf8')) !== raw ||
      JSON.stringify(await inventory(join(root, 'conversations'))) !== manifest
    )
      throw Error('工作空间恢复副本不完整，已保留原件并暂停迁移')
  }
  if (await exists(target, true)) return verify(target)
  const stage = join(parent, '.pending-' + randomUUID())
  await mkdir(stage, { mode: 0o700 })
  try {
    if (files) {
      const destination = join(stage, 'conversations')
      await mkdir(destination, { mode: 0o700 })
      for (const { name } of files) await copyFile(join(bodies, name), join(destination, name))
    }
    await writeFile(join(stage, 'snapshot.json'), raw, { flag: 'wx', mode: 0o600 })
    await verify(stage)
    await rename(stage, target)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
