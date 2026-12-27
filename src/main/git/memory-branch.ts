import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareTransfer, type TransferContext } from './git-transfer'
import { syncScoped } from './sync-diary'

export class MemoryBranchError extends Error {}

export type MemoryExport = {
  repository: string
  branch: string
  body: string
  head?: string
  attempts: string[]
  recordAttempt?: () => Promise<void>
  valid: () => boolean
}
type Prepared = Awaited<ReturnType<typeof prepareTransfer>>

async function remoteTip(run: Prepared['run'], root: string, url: string, ref: string) {
  const line = await run(root, ['ls-remote', '--refs', '--', url, ref])
  if (!line) return
  const [sha] = line.split('\t')
  if (!/^[a-f0-9]{40}$/.test(sha) || line !== sha + '\t' + ref)
    throw new MemoryBranchError('无法核实远端记忆分支')
  return sha
}

export type MemoryCleanup = Pick<MemoryExport, 'repository' | 'branch' | 'head' | 'valid'> & {
  installation: string
}
export function memoryBranch(installation: string) {
  return 'studio-memory-' + installation.replaceAll('-', '').slice(0, 16)
}
export function digest(body: string) {
  return createHash('sha256').update(body).digest('hex')
}

async function withMemoryTransfer<T>(
  branch: string,
  url: string,
  context: TransferContext,
  execute: (
    root: string,
    transfer: { action: 'diary-sync'; workspacePath: string; url: string },
    prepared: Prepared,
  ) => Promise<T>,
) {
  if (!/^studio-memory-[a-f0-9]{16}$/.test(branch)) throw Error('记忆分支无效')
  const dir = await mkdtemp(join(tmpdir(), 'studio-memory-'))
  try {
    const root = await realpath(dir)
    const transfer = { action: 'diary-sync' as const, workspacePath: root, url }
    return await execute(root, transfer, await prepareTransfer(transfer, context))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function deleteMemoryBranch(
  input: MemoryCleanup,
  url: string,
  context: TransferContext,
) {
  if (input.branch !== memoryBranch(input.installation)) throw Error('只能删除本机记忆分支')
  return withMemoryTransfer(input.branch, url, context, async (root, _, { run }) => {
    const ref = 'refs/heads/' + input.branch
    await run(root, ['init', '--bare'])
    const tip = () => remoteTip(run, root, url, ref)
    const head = await tip()
    if (!head) return
    if (!input.head)
      throw new MemoryBranchError(
        '原仓分支存在但缺少本机同步回执，无法核实归属。已保留该分支，请自行在 GitHub 核对处理。',
      )
    if (input.head !== head)
      throw new MemoryBranchError('原仓分支已被修改，已保留该分支，请在 GitHub 核对。')
    await context.beforeSyncWrite?.(url)
    if (!input.valid()) throw Error('清理目标发生变化')
    // An exact lease prevents deleting a branch changed since the read above.
    try {
      await run(root, [
        'push',
        '--no-follow-tags',
        '--force-with-lease=' + ref + ':' + head,
        '--',
        url,
        ':' + ref,
      ])
    } catch (error) {
      if (await tip()) throw error
      return
    }
    if (await tip()) throw Error('原仓分支仍存在')
  })
}

export async function syncMemoryBranch(input: MemoryExport, url: string, context: TransferContext) {
  return withMemoryTransfer(input.branch, url, context, async (root, transfer, { flags, run }) => {
    const path = 'memory.json'
    const ref = 'refs/heads/' + input.branch
    if (!input.head && input.body === '[]') {
      const tip = await remoteTip(run, root, url, ref)
      if (!input.valid()) throw Error('记忆范围已变化')
      // null is an explicit receipt for an absent ref. Never infer absence from an empty selection.
      if (!tip) return null
      if (!input.attempts.length)
        throw new MemoryBranchError('远端已存在未核实的本机记忆分支，请在 GitHub 核对原有内容。')
    }
    const checked = {
      ...context,
      async beforeSyncWrite(remote: string) {
        await context.beforeSyncWrite?.(remote)
        // Only an actual outgoing write can become a lost receipt. A rejected
        // projection must never create permission to adopt that tree on retry.
        await input.recordAttempt?.()
      },
    }
    const result = await syncScoped(root, url, transfer, checked, flags, {
      noun: '记忆',
      pathspecs: [path],
      shareable: (p) => p === path,
      commitMessage: '更新私人记忆',
      textConflict: /$a/,
      projection: {
        ref,
        async prepare(git, tip) {
          if (tip) {
            if (!/^100644 blob [0-9a-f]{40}\tmemory\.json\n$/.test(await git(['ls-tree', tip])))
              throw new MemoryBranchError('记忆分支包含其他文件，已停止同步，请在 GitHub 核对。')
            // A push whose reply was lost can be adopted only when its bytes match our durable intent.
            if (
              tip !== input.head &&
              !input.attempts.includes(digest(await git(['show', tip + ':' + path])))
            )
              throw new MemoryBranchError('远端已被修改，已停止同步，请在 GitHub 核对。')
            await git(['update-ref', 'HEAD', tip])
            await git(['read-tree', tip])
          } else if (input.head) throw Error('记忆分支已被移除')
          await writeFile(join(root, path), input.body, { flag: 'wx', mode: 0o600 })
        },
      },
    })
    if (!result.target || result.diverged || result.target !== result.head)
      throw Error('未核实推送')
    return result.target
  })
}
