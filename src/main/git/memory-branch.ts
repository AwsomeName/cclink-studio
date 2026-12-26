import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareTransfer, type TransferContext } from './git-transfer'
import { syncScoped } from './sync-diary'

export type MemoryExport = {
  repository: string
  customRepository?: string
  branch: string
  body: string
  head?: string
  attempts: string[]
  valid: () => boolean
}
export function digest(body: string) {
  return createHash('sha256').update(body).digest('hex')
}

export async function syncMemoryBranch(input: MemoryExport, url: string, context: TransferContext) {
  if (!/^studio-memory-[a-f0-9]{16}$/.test(input.branch)) throw Error('记忆分支无效')
  const dir = await mkdtemp(join(tmpdir(), 'studio-memory-'))
  try {
    const root = await realpath(dir)
    const transfer = { action: 'diary-sync' as const, workspacePath: root, url }
    const { flags } = await prepareTransfer(transfer, context)
    const path = 'memory.json'
    const result = await syncScoped(root, url, transfer, context, flags, {
      noun: '记忆',
      pathspecs: [path],
      shareable: (p) => p === path,
      commitMessage: '更新私人记忆',
      textConflict: /$a/,
      projection: {
        ref: 'refs/heads/' + input.branch,
        async prepare(git, tip) {
          if (tip) {
            if (!/^100644 blob [0-9a-f]{40}\tmemory\.json\n$/.test(await git(['ls-tree', tip])))
              throw Error('记忆分支包含其他文件')
            // A push whose reply was lost can be adopted only when its bytes match our durable intent.
            if (
              tip !== input.head &&
              !input.attempts.includes(digest(await git(['show', tip + ':' + path])))
            )
              throw Error('远端已被修改')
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
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
