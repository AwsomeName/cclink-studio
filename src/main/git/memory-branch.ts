import { gitObjectId, type PushIntent } from '../../shared/personal-memory'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareTransfer, type TransferContext } from './git-transfer'
import { syncScoped } from './sync-diary'

export class MemoryBranchError extends Error {}
const modifiedTip = '远端已被修改，已停止同步，请在 GitHub 核对。'

export type MemoryExport = {
  repository: string
  branch: string
  body: string
  head?: string
  rebind?: boolean
  repositoryId: number
  objectFormat?: 'sha1' | 'sha256'
  intent?: PushIntent
  recordAttempt: (intent: PushIntent) => Promise<void>
  valid: () => boolean
}
type Prepared = Awaited<ReturnType<typeof prepareTransfer>>

async function remoteTip(run: Prepared['run'], root: string, url: string, ref: string) {
  const line = await run(root, ['ls-remote', '--refs', '--', url, ref])
  if (!line) return
  const [sha] = line.split('\t')
  if (!gitObjectId.safeParse(sha).success || line !== sha + '\t' + ref)
    throw new MemoryBranchError('无法核实远端记忆分支')
  return sha
}

export type MemoryCleanup = Pick<MemoryExport, 'repository' | 'branch' | 'head' | 'valid'> & {
  installation: string
  beforeDelete?: () => Promise<void>
  repositoryId?: number
  intent?: PushIntent
}
export function memoryBranch(installation: string) {
  return 'studio-memory-' + installation.replaceAll('-', '').slice(0, 16)
}
function ownsTip(
  input: { intent?: PushIntent; repositoryId?: number; head?: string },
  ref: string,
  tip: string,
) {
  const { intent, head, repositoryId } = input
  return (
    tip === head ||
    (intent &&
      intent.repositoryId === repositoryId &&
      intent.ref === ref &&
      intent.previous === (head ?? null) &&
      intent.commit === tip)
  )
}

export async function verifyMemoryBranch(
  input: Pick<MemoryExport, 'branch' | 'head' | 'valid'>,
  url: string,
  context: TransferContext,
) {
  await withMemoryTransfer(input.branch, url, context, async (root, _, { run }) => {
    const head = await remoteTip(run, root, url, 'refs/heads/' + input.branch)
    if (!input.valid() || head !== input.head)
      throw new MemoryBranchError('新仓记忆分支已变化，已保留原仓分支，请重新核对')
  })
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
    const sha256 = (input.head ?? input.intent?.commit)?.length === 64
    await run(root, ['init', '--bare', ...(sha256 ? ['--object-format=sha256'] : [])])
    const tip = () => remoteTip(run, root, url, ref)
    const head = await tip()
    if (!head) return
    if (!input.head && !ownsTip(input, ref, head))
      throw new MemoryBranchError(
        '原仓分支存在但缺少本机同步回执，无法核实归属。已保留该分支，请自行在 GitHub 核对处理。',
      )
    if (!ownsTip(input, ref, head))
      throw new MemoryBranchError('原仓分支已被修改，已保留该分支，请在 GitHub 核对。')
    await context.beforeSyncWrite?.(url)
    // Last remote read before the leased deletion, after inspecting the source and its protection.
    await input.beforeDelete?.()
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
    if ((!input.head || input.rebind) && input.body === '[]') {
      const tip = await remoteTip(run, root, url, ref)
      if (!input.valid()) throw Error('记忆范围已变化')
      if (!tip) return null
      if (!ownsTip(input, ref, tip))
        throw new MemoryBranchError(
          input.head
            ? modifiedTip
            : '远端已存在未核实的本机记忆分支，请先在 GitHub 核对并移走原分支。',
        )
    }
    const result = await syncScoped(root, url, transfer, context, flags, {
      noun: '记忆',
      pathspecs: [path],
      shareable: (p) => p === path,
      commitMessage: '更新私人记忆',
      textConflict: /$a/,
      projection: {
        ref,
        objectFormat:
          input.objectFormat ??
          ((input.head ?? input.intent?.commit)?.length === 64 ? 'sha256' : undefined),
        assertCurrent() {
          if (!input.valid()) throw new MemoryBranchError('同步目标或范围已变化')
        },
        async beforePush(commit, previous) {
          if (!gitObjectId.safeParse(commit).success)
            throw new MemoryBranchError('未能核实本机记忆提交')
          await input.recordAttempt({
            repositoryId: input.repositoryId,
            ref,
            previous: previous || null,
            commit,
          })
        },
        async prepare(git, tip) {
          if (tip) {
            if (
              !/^100644 blob (?:[0-9a-f]{40}|[0-9a-f]{64})\tmemory\.json\n$/.test(
                await git(['ls-tree', tip]),
              )
            )
              throw new MemoryBranchError('记忆分支包含其他文件，已停止同步，请在 GitHub 核对。')
            // A matching file is not a receipt. Require this installation's exact outgoing commit.
            if (!ownsTip(input, ref, tip)) throw new MemoryBranchError(modifiedTip)
            await git(['update-ref', 'HEAD', tip])
            await git(['read-tree', tip])
          } else if (input.head && !input.rebind)
            throw new MemoryBranchError('记忆分支已被移除，已停止同步，请检查远端分支或重新绑定')
          await writeFile(join(root, path), input.body, { flag: 'wx', mode: 0o600 })
        },
      },
    })
    if (!result.target || result.diverged || result.target !== result.head)
      throw Error('未核实推送')
    return result.target
  })
}
