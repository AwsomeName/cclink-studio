import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { shell } from 'electron'
import { it, expect, vi, afterEach } from 'vitest'
import { setup } from './transfer.test-support'
import { CloudStorageService } from './service'
import { stagePath } from './archive'
import { execFileSync } from 'node:child_process'
import { inventory, riskyAttributes } from './inventory'
import { DriveError } from './errors'
vi.mock('electron', () => ({ shell: { trashItem: vi.fn(async () => {}) } }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function fixture() {
  const f = await setup(),
    root = join(f.root, '素材')
  mkdirSync(join(root, 'nested', 'empty'), { recursive: true })
  writeFileSync(join(root, 'nested', '中文.mp4'), 'source')
  writeFileSync(join(root, '.cclink-manifest.jsonl'), 'hidden')
  const send = (
    folderMode: 'archive' | 'tree',
    moveToTrash = true,
    policy: 'update' | 'skip' | 'copy' = 'update',
  ) =>
    f.send({
      action: 'upload',
      filePath: root,
      folderId: 'external',
      requestId: crypto.randomUUID(),
      folderMode,
      moveToTrash,
      policy,
    })
  const start = async (...args: Parameters<typeof send>) => {
    const result = await send(...args)
    if (!result.ok || !result.taskId) throw Error(JSON.stringify(result))
    return result.taskId
  }
  return { ...f, dir: root, sendTree: send, begin: start }
}
it.each(['archive', 'tree'] as const)(
  'verifies all items before moving %s as one',
  async (mode) => {
    const f = await fixture()
    try {
      const id = await f.begin(mode)
      const j = await f.wait(id, 'done')
      expect(j.items).toMatchObject({ verified: 5, failed: 0 })
      expect(shell.trashItem).toHaveBeenCalledExactlyOnceWith(f.dir)
      if (mode === 'archive') {
        expect(j.name).toBe('素材.tar.zst')
        expect(f.server.files.size).toBe(1)
        await vi.waitFor(() => expect(readdirSync(join(f.directory, 'staging'))).toEqual([]))
      } else {
        expect(f.server.files.size).toBe(5)
        expect([...f.server.files.values()].some((x) => x.name === 'empty')).toBe(true)
      }
      const skipped = await f.wait(await f.begin(mode, true, 'skip'), 'skipped')
      expect(skipped.verified).toBe(false)
      expect(shell.trashItem).toHaveBeenCalledTimes(1)
    } finally {
      await f.close()
    }
  },
)
it.each(['tree', 'archive'] as const)(
  'retains the entire %s source when a nested file appears mid-upload',
  async (mode) => {
    const f = await fixture()
    try {
      f.server.commit.mockImplementationOnce(() => {
        writeFileSync(join(f.dir, 'nested', 'late'), '!')
        return undefined
      })
      const id = await f.begin(mode)
      expect((await f.wait(id, mode === 'tree' ? 'blocked' : 'needs_verification')).reason).toBe(
        'source_changed',
      )
      expect(shell.trashItem).not.toHaveBeenCalled()
    } finally {
      await f.close()
    }
  },
)
it.each(['tree', 'archive'] as const)(
  'recovers only unverified %s items with their own session and stable target',
  async (mode) => {
    const f = await fixture()
    let next: CloudStorageService | undefined
    try {
      if (mode === 'tree') f.server.put.mockImplementationOnce(() => undefined)
      f.server.put.mockImplementationOnce(() => {
        throw Error('offline')
      })
      const id = await f.begin(mode, false)
      const paused = await f.wait(id, 'paused')
      if (mode === 'tree') expect(paused.items).toMatchObject({ failed: 1 })
      else expect(existsSync(stagePath(f.directory, paused))).toBe(true)
      const puts = f.server.put.mock.calls.length
      await f.service.stop()
      next = new CloudStorageService(f.directory, f.credentials, vi.fn(), f.files, f.saved)
      await new Promise((resolve) => setImmediate(resolve))
      expect(
        await f.send({ action: 'control', taskId: id, operation: 'resume' }, next),
      ).toMatchObject({ ok: true })
      await f.wait(id, 'done', next)
      expect(f.server.put.mock.calls[puts][0]).toMatch(/^bytes \*\//)
      expect(f.server.data.size).toBe(mode === 'tree' ? 2 : 1)
      expect(f.server.sessions.size).toBe(mode === 'tree' ? 2 : 1)
    } finally {
      await next?.stop()
      await f.close()
    }
  },
)
it('ignores only exact system attributes, including on a single path containing colons', () => {
  const paths = ['/clips/a: b', '/clips/c']
  const markers = ['provenance', 'macl', 'quarantine', 'lastuseddate#PS']
    .map((key) => paths[0] + ': com.apple.' + key + '\n')
    .join('')
  expect(riskyAttributes(paths.slice(0, 1), markers)).toBe(false)
  for (const key of [
    'com.apple.ResourceFork',
    'company.data',
    'com.apple.provenance.extra',
    'company: com.apple.macl',
    'com.apple.FinderInfo',
  ]) {
    expect(riskyAttributes(paths, markers + paths[1] + ': ' + key + '\n')).toBe(true)
  }
  expect(riskyAttributes(paths, 'unrecognized output')).toBe(true)
})
it.runIf(process.platform === 'darwin').each(['archive', 'tree'] as const)(
  'retains %s originals when a nested file has custom metadata',
  async (mode) => {
    const f = await fixture()
    try {
      execFileSync('/usr/bin/xattr', [
        '-w',
        'test.studio.data',
        'extra',
        join(f.dir, 'nested', '中文.mp4'),
      ])
      const job = await f.wait(await f.begin(mode), 'done')
      expect(job).toMatchObject({ verified: true, localTrash: 'retained', reason: 'metadata' })
      expect(shell.trashItem).not.toHaveBeenCalled()
    } finally {
      await f.close()
    }
  },
)
it('invalidates a whole-tree receipt when a child has a different Drive version', async () => {
  const f = await fixture()
  try {
    const taskId = await f.begin('tree', false)
    await f.wait(taskId, 'done')
    const child = [...f.server.files.values()].find((file) => file.name === '中文.mp4')!
    f.service.queue.observe([child])
    expect(f.service.queue.lookup(taskId).verified).toBe(true)
    f.service.queue.observe([{ ...child, version: '999' }])
    expect(f.service.queue.lookup(taskId).verified).toBe(false)
  } finally {
    await f.close()
  }
})
it('blocks links and names the offending entry before sending', async () => {
  const f = await fixture()
  try {
    symlinkSync(f.path, join(f.dir, 'alias'))
    expect(await f.sendTree('tree')).toMatchObject({
      ok: false,
      code: 'unsafe_item',
      safeMessage: expect.stringContaining('alias'),
    })
    expect(f.server.put).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})
it('does not fall back to a tree when the staging volume is full', async () => {
  const f = await fixture()
  try {
    vi.spyOn(f.service.queue.budget, 'reserve').mockRejectedValueOnce(new DriveError('no_space'))
    const job = await f.wait(await f.begin('archive'), 'paused')
    expect(job.message).toContain('保持原目录')
    expect(f.server.sessions.size).toBe(0)
  } finally {
    await f.close()
  }
})
it('refuses corrupt staging and preserves a replacement on cancellation', async () => {
  const f = await fixture()
  try {
    f.server.put.mockImplementationOnce(() => {
      throw Error('offline')
    })
    const id = await f.begin('archive'),
      j = await f.wait(id, 'paused'),
      path = stagePath(f.directory, j)
    const { renameSync } = await import('node:fs')
    renameSync(path, path + '.original')
    writeFileSync(path, 'other')
    await f.send({ action: 'control', taskId: id, operation: 'resume' })
    expect((await f.wait(id, 'blocked')).reason).toBe('archive_invalid')
    await f.send({ action: 'control', taskId: id, operation: 'cancel' })
    expect(f.service.queue.lookup(id).residue).toBe(path)
    expect(readFileSync(path, 'utf8')).toBe('other')
    expect(shell.trashItem).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})
it('includes empty files and crosses multiple inventory pages', async () => {
  const f = await fixture()
  try {
    for (let i = 0; i < 260; i++) writeFileSync(join(f.dir, String(i)), '')
    expect((await inventory(f.dir, f.files)).entries).toHaveLength(265)
    expect((await f.wait(await f.begin('archive', false), 'done')).items?.verified).toBe(265)
  } finally {
    await f.close()
  }
})

it('exposes bounded task-scoped pages without upload credentials', async () => {
  const f = await fixture()
  try {
    for (let i = 0; i < 51; i++) writeFileSync(join(f.dir, 'extra' + i), 'x')
    const taskId = await f.begin('archive', false)
    await f.wait(taskId, 'done')
    const page = (itemOffset: number) =>
      f.service.query({ action: 'transfers', taskId, itemOffset })
    const first = await page(0),
      last = await page(50)
    if (!first.ok || !last.ok) throw Error('missing receipt')
    expect(first.entries).toHaveLength(50)
    expect(last.entries).toHaveLength(6)
    expect(last.entries?.at(-1)).toMatchObject({
      state: 'verified',
      path: 'nested/中文.mp4',
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(JSON.stringify(first)).not.toMatch(/credentialRef|upload_id|sentinel-/)
    expect(await f.service.query({ action: 'transfers', itemOffset: 0 })).toMatchObject({
      ok: false,
    })
  } finally {
    await f.close()
  }
})
it('handles a large file with a stale child session, updating only the matching file ID', async () => {
  const f = await fixture()
  try {
    writeFileSync(join(f.dir, 'nested', '中文.mp4'), Buffer.alloc(16777220, 41))
    const first = await f.wait(await f.begin('tree', false), 'done')
    const ids = [...f.server.files.keys()]
    f.server.put
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw Error('offline')
      })
    const id = await f.begin('tree', false)
    const paused = await f.wait(id, 'paused')
    expect(paused.fileId).toBe(first.fileId)
    expect(paused.credentialRef).toBe('extension:google-drive:upload:' + id)
    f.server.put.mockImplementationOnce(() => new Response(null, { status: 410 }))
    expect(await f.send({ action: 'control', operation: 'resume', taskId: id })).toMatchObject({
      ok: true,
    })
    const done = await f.wait(id, 'done')
    expect(done.items?.verified).toBe(5)
    expect([...f.server.files.keys()]).toEqual(ids)
    expect(f.credentials.resolveCredential(paused.credentialRef!)).toBeFalsy()
    expect(shell.trashItem).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})
it('will not move a tree after a previously completed child changes remotely', async () => {
  const f = await fixture()
  try {
    f.server.commit
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        const child = [...f.server.files.values()].find((v) => v.name === '.cclink-manifest.jsonl')!
        child.version = '99'
        return undefined
      })
    const id = await f.begin('tree')
    expect((await f.wait(id, 'blocked')).reason).toBe('conflict')
    expect(shell.trashItem).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})
it('removes its own staged archive and live URI on cancel', async () => {
  const f = await fixture()
  try {
    f.server.put.mockImplementationOnce(() => {
      throw Error('offline')
    })
    const taskId = await f.begin('archive')
    const j = await f.wait(taskId, 'paused')
    expect(await f.send({ action: 'control', operation: 'cancel', taskId })).toMatchObject({
      ok: true,
    })
    expect(existsSync(stagePath(f.directory, j))).toBe(false)
    expect(f.credentials.resolveCredential(j.credentialRef!)).toBeFalsy()
    expect(shell.trashItem).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})

it.each(['archive', 'tree'] as const)(
  'rechecks %s after slow editor checks before moving',
  async (mode) => {
    const f = await fixture()
    try {
      f.saved.mockImplementationOnce(async () => {
        const file = [...f.server.files.values()].find((item) => item.md5Checksum)!
        file.version = '99'
        return true
      })
      const job = await f.wait(
        await f.begin(mode),
        mode === 'tree' ? 'blocked' : 'needs_verification',
      )
      expect(job).toMatchObject({ reason: 'conflict', verified: false, localTrash: 'retained' })
      expect(shell.trashItem).not.toHaveBeenCalled()
    } finally {
      await f.close()
    }
  },
)
