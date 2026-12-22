import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function withReleaseWorktree(ref, callback) {
  // A short path keeps Electron's Unix sockets below the macOS path limit.
  const root = mkdtempSync(
    join(realpathSync(process.platform === 'darwin' ? '/tmp' : tmpdir()), 'studio-'),
  )
  const source = join(root, 'source')
  console.log('临时工作树 ' + source)
  let added = false
  try {
    execFileSync('git', ['worktree', 'add', '--quiet', '--detach', source, ref])
    added = true
    return await callback(source, root)
  } finally {
    if (added) execFileSync('git', ['worktree', 'remove', '--force', source])
    rmSync(root, { recursive: true, force: true })
  }
}
