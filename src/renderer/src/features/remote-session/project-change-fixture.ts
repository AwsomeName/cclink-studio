import { textDigest } from '@shared/project-remote-read'
import { vi } from 'vitest'
import type { ChangeStatus, ChangeFile, ProjectChangeApi } from '@shared/ipc/project-change'

// Simulate the IPC projection against the strings produced by the renderer tests.
// Real provider reads, canonicalization and durable receipts are tested in main.
export function changeFixture(read: (path: string) => string | undefined) {
  let status: ChangeStatus | undefined
  let files: ChangeFile[] = []
  const apply: ProjectChangeApi = async ({ request: r }) => {
    if (r.op === 'prepare') {
      if (status) throw Error('请先核对上一条远程指令')
      if (r.plan.scope === 'capability') throw Error()
      files = r.plan.files
      status = { marker: r.plan.marker, state: 'prepared', checks: [] }
    } else if (r.op === 'end') status = undefined
    else if (r.op === 'report' && status) status = { ...status, ...r }
    else if (r.op === 'verify' && status) {
      const checks = await Promise.all(
        files.map(async ({ path, hash, original }) => {
          const content = read(path)
          const actual = content === undefined ? null : await textDigest(content)
          return {
            path,
            result:
              actual === hash
                ? ('verified' as const)
                : actual === original
                  ? ('unchanged' as const)
                  : ('mismatch' as const),
          }
        }),
      )
      status = { ...status, checks }
      if (status.state !== 'failed' && checks.every((c) => c.result === 'verified')) {
        status = undefined
        return { status: { state: 'verified', marker: r.marker, checks } }
      }
    }
    return { status }
  }
  return vi.fn(apply)
}
