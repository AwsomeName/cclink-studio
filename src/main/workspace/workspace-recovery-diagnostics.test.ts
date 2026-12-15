import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceRecoveryDiagnostics } from './workspace-recovery-diagnostics'

const empty = {
  workspaceRef: null,
  ownerRef: null,
  source: null,
  summary: null,
  previousSummary: null,
  primaryStatus: null,
  backupStatus: null,
}

describe('WorkspaceRecoveryDiagnostics', () => {
  let directory: string
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cclink-recovery-'))
  })
  afterEach(() => rm(directory, { recursive: true, force: true }))

  it.skipIf(process.platform === 'win32')(
    'does not wait for the Documents copy while macOS is still asking for access',
    async () => {
      const trace = join(directory, 'trace.json')
      const document = join(directory, 'log.md')
      // Opening a pipe nobody reads blocks, like a write that waits for the permission answer.
      execFileSync('/usr/bin/mkfifo', [`${document}.tmp`])
      const diagnostics = new WorkspaceRecoveryDiagnostics(trace, document, '1.0.0')

      diagnostics.record({ event: 'state-index-loaded', outcome: 'primary', ...empty })
      diagnostics.record({ event: 'shutdown-flush', outcome: 'main-queues-drained', ...empty })
      await diagnostics.flush()

      expect(JSON.parse(await readFile(trace, 'utf-8')).entries).toHaveLength(2)
      expect(diagnostics.getSnapshot().documentStatus).toBe('pending')

      // Answered: the blocked write finishes, and everything recorded meanwhile is written too.
      await readFile(`${document}.tmp`)
      await vi.waitFor(async () => expect((await lstat(document)).isFile()).toBe(true))
      expect(await readFile(document, 'utf-8')).toContain('shutdown-flush')
      expect(diagnostics.getSnapshot().documentStatus).toBe('ok')
    },
  )
})
