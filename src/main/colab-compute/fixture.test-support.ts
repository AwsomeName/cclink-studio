import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { vi } from 'vitest'
import { ColabComputeService } from './service'
import type { Command } from './cli'

export async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'studio-colab-'))
  const root = join(base, 'workspace')
  await mkdir(root)
  await writeFile(join(root, 'test.py'), 'print(1)')
  const directory = join(base, 'colab-compute')
  const sessions = new Map<string, string>()
  const config = {
    now: 1000,
    who: 'Email: sample@example.org',
    fail: '',
    stopFail: false,
    hook: (_args: string[]) => {},
    blocked: '',
  }
  const cli = vi.fn<Command>(async (args, signal) => {
    const [action, flag, id] = args
    config.hook(args)
    signal?.throwIfAborted()
    if (action === config.blocked && signal)
      return new Promise<string>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      )
    if (config.fail === action || (action === 'stop' && config.stopFail))
      throw Error('CLI failure access_token=secret-test')
    switch (action) {
      case '--version':
        return 'colab 0.8.1'
      case 'whoami':
        return config.who
      case 'usage':
        return (
          'Current balance: 10.0 compute units\nUsage rate: 2.5/hr\nActive assignments: ' +
          sessions.size
        )
      case 'sessions':
        return (
          [...sessions]
            .map(
              ([name, endpoint]) =>
                '[' + name + '] ' + endpoint + ' | Hardware: L4 | Shape: default | Variant: GPU',
            )
            .join('\n') || '[colab] No active sessions found on server.'
        )
      case 'download':
        await writeFile(args[4], 'downloaded')
        break
      case 'run':
      case 'new':
        sessions.set(id, 'ep-' + id)
        break
      case 'stop':
        for (const [n, e] of sessions)
          if (flag === '--all' ? n !== '?' : n === id || e === id) sessions.delete(n)
        break
    }
    return 'done'
  })
  const service = new ColabComputeService(directory, vi.fn(), cli, () => config.now)
  return {
    root,
    base,
    directory,
    config,
    service,
    cli,
    sessions,
    async clean() {
      try {
        await service.stop()
      } finally {
        await rm(base, { recursive: true, force: true })
      }
    },
  }
}
