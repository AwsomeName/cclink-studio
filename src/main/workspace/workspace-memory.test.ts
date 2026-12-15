import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import type { MemoryRequest } from '../../shared/workspace-memory'
import type { FileService } from '../fs/file-service'
import { WorkspaceMemory } from './workspace-memory'
let dir: string
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
it('gates requests, coalesces identical sources, protects pins and tombstones across reload and failure', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'memory-state-')))
  try {
    let memory = new WorkspaceMemory()
    const sender = new EventEmitter() as WebContents
    const files = { withAccess: (_: unknown, fn: () => unknown) => fn() } as FileService
    const generate = vi.fn(async () =>
      JSON.stringify(
        ['intro', 'progress', 'memo'].map((area) => ({ area, text: area, quote: '原型', ref: 1 })),
      ),
    )
    const send = (request: MemoryRequest) =>
      memory.request(
        dir,
        request,
        sender,
        files,
        () => true,
        async () => [],
        generate,
      )
    await writeFile(join(dir, 'README.md'), '原型')
    await send({ action: 'check' })
    expect(generate).not.toHaveBeenCalled()
    await send({ action: 'enable', enabled: true })
    let state = await send({ action: 'check' })
    expect(state.items).toHaveLength(3)
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 70000)
    await send({ action: 'check' })
    expect(generate).toHaveBeenCalledTimes(1)
    for (const [area, text] of [
      ['intro', '手动'],
      ['memo', ''],
    ] as const) {
      state = await send({ action: 'edit', area, text, locked: true, revision: state.revision })
    }
    memory = new WorkspaceMemory()
    await writeFile(join(dir, 'README.md'), '第二版原型')
    state = await send({ action: 'check' })
    expect(generate).toHaveBeenCalledTimes(2)
    expect(state.items.map((i) => i.text)).toEqual(['手动', 'progress'])
    generate.mockRejectedValueOnce(Error())
    const failed = await send({ action: 'refresh' })
    expect(failed.error).toContain('未覆盖')
    expect(failed.items).toEqual(state.items)
    await send({ action: 'enable', enabled: false })
    now.mockReturnValue(Date.now() + 500000)
    await writeFile(join(dir, 'README.md'), '第三版原型')
    await send({ action: 'check' })
    expect(generate).toHaveBeenCalledTimes(3)
  } finally {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  }
})
