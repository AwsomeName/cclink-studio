import { rename, writeFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { vi } from 'vitest'
import { KaggleComputeService } from './service'
import type { KaggleBridge, Operation } from './bridge'

export function fixture(root: string, directory: string) {
  const state = {
    owner: 'alice',
    open: true,
    status: 'RUNNING',
    fail: '',
    dataset: 'ready',
    unsafe: false,
    missing: false,
  }
  const hash = 'c'.repeat(64)
  const bridge = vi.fn<KaggleBridge>(async (op, q) => {
    if (op === state.fail) throw Error('timeout KGAT_foobar')
    switch (op) {
      case 'probe':
        return { owner: state.owner, auth: 'OAUTH', version: '2.2.6', sdk: '0.1.40' }
      case 'quota':
        return { gpu: null, tpu: null, refreshAt: null }
      case 'stage':
        return { sourceHash: hash, bundleHash: q.uploads ? hash : '', inputsHash: hash }
      case 'createDataset':
        return true
      case 'datasetStatus':
        return { state: state.dataset, datasetId: state.dataset === 'ready' ? 1 : null }
      case 'push':
        return 7
      case 'status':
        return state.missing ? { missing: true } : { status: state.status, kernelId: 7, reason: '' }
      case 'logs':
        return { text: 'ok KGRT_test', truncated: false, untrusted: true }
      case 'output':
        if (q.stage) {
          const target = join(String(q.stage), 'out')
          if (state.unsafe) await symlink(join(root, 'train.py'), target)
          else await writeFile(target, '42')
          if (state.fail === 'interrupted') throw Error('offline')
        }
        return { outputs: 1, checkpoint: true, tree: hash, manifest: hash }
      case 'publish':
        await rename(String(q.stage), join(String(q.root), String(q.output)))
        return true
      case 'deleteKernel':
      case 'deleteDataset':
        return true
    }
  })
  const openUrl = vi.fn(async (_url: string) => {})
  return {
    state,
    bridge,
    openUrl,
    count: (op: Operation) => bridge.mock.calls.filter(([o]) => o === op).length,
    service: () =>
      new KaggleComputeService(directory, {
        bridge,
        open: (p) => p === root && state.open,
        openUrl,
        origin: async () => {},
        check: async (p) => p,
        changed: () => {},
        wait: async () => {},
      }),
  }
}
export const run = { script: 'train.py', gpu: 'CPU', minutes: 60, output: 'results' } as const
