import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { replaceFileFrom } from '../runtime/protected-folder'
import { WorkspaceRecoveryDiagnostics } from './workspace-recovery-diagnostics'

vi.mock('../runtime/protected-folder', { spy: true })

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
    vi.mocked(replaceFileFrom).mockClear()
    directory = await mkdtemp(join(tmpdir(), 'cclink-recovery-'))
  })
  afterEach(() => rm(directory, { recursive: true, force: true }))

  it('handles a failed background trace write immediately and persists both entries on retry', async () => {
    const trace = join(directory, 'trace.json')
    const diagnostics = new WorkspaceRecoveryDiagnostics(trace, join(directory, 'log.md'), '1.0.0')
    await mkdir(trace + '.tmp')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      diagnostics.record({ event: 'state-index-loaded', outcome: 'primary', ...empty })
      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('恢复轨迹写入失败')),
      )
      await vi.waitFor(() => expect(diagnostics.getSnapshot().documentStatus).toBe('ok'))
      await rm(trace + '.tmp', { recursive: true })
      diagnostics.record({ event: 'shutdown-flush', outcome: 'main-queues-drained', ...empty })
      await diagnostics.flush()
      expect(JSON.parse(await readFile(trace, 'utf8')).entries).toHaveLength(2)
      await vi.waitFor(async () =>
        expect(await readFile(join(directory, 'log.md'), 'utf8')).toContain('shutdown-flush'),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'does not wait for the Documents copy while macOS is still asking for access',
    async () => {
      const trace = join(directory, 'trace.json')
      const document = join(directory, 'log.md')
      let answer = (): void => undefined
      vi.mocked(replaceFileFrom).mockImplementationOnce(async (source, target) => {
        await new Promise<void>((resolve) => (answer = resolve))
        await copyFile(source, target)
      })
      const diagnostics = new WorkspaceRecoveryDiagnostics(trace, document, '1.0.0')

      diagnostics.record({ event: 'state-index-loaded', outcome: 'primary', ...empty })
      diagnostics.record({ event: 'shutdown-flush', outcome: 'main-queues-drained', ...empty })
      await diagnostics.flush()

      expect(JSON.parse(await readFile(trace, 'utf-8')).entries).toHaveLength(2)
      expect(diagnostics.getSnapshot().documentStatus).toBe('pending')

      // Answered: the blocked write finishes, and everything recorded meanwhile is written too.
      await vi.waitFor(() => expect(replaceFileFrom).toHaveBeenCalledTimes(1))
      answer()
      await vi.waitFor(() => expect(replaceFileFrom).toHaveBeenCalledTimes(2))
      await vi.waitFor(async () =>
        expect(await readFile(document, 'utf-8')).toContain('shutdown-flush'),
      )
      await vi.waitFor(() => expect(diagnostics.getSnapshot().documentStatus).toBe('ok'))
    },
  )
})
