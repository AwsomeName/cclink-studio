import { peerProgram } from './transfer-peer'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  cp,
  chmod,
  utimes,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  realpath,
  symlink,
  readdir,
  rm,
  rename,
  open,
  stat,
  truncate,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { hostsIpc } from '../../shared/ipc/hosts'
import {
  type TransferRequest,
  type HostJob,
  type ConflictPolicy,
} from '../../shared/ipc/host-transfer'
import { HostFileTransferService } from './host-file-transfer-service'
import { connectionError, TransferChannel, TransferError } from './transfer-channel'

const remote = randomUUID()
const local = 'local'
let root: string, a: string, b: string, service: HostFileTransferService
const release = vi.fn()
const make = () =>
  new HostFileTransferService(
    join(root, 'profile'),
    () => ({ command: '/bin/sh', args: ['-c'] }),
    () => release,
  )
async function action(q: TransferRequest) {
  const r = await service.handle(hostsIpc.transfer.parseArgs([q])[0])
  if (!r.ok) throw Error(r.message)
  return r.jobs[0]
}
async function wait(state: HostJob['state']) {
  let j: HostJob
  await vi.waitFor(
    async () => {
      j = await action({ action: 'status' })
      expect(j.state, j.message).toBe(state)
    },
    { interval: 10, timeout: 4000 },
  )
  return j!
}
const copy = (names = ['sample'], target = b) =>
  action({
    action: 'copy',
    from: { host: remote, path: a },
    to: { host: local, path: target },
    names,
    targetSide: 'right',
  })
async function decide(policy: ConflictPolicy, all = false) {
  const j = await wait('conflict')
  return action({ action: 'resolve', policy, all, id: j.id, conflict: j.conflict!.id })
}

describe.skipIf(process.platform === 'win32')('host transfer', () => {
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'studio-xfer-')))
    a = join(root, 'source')
    b = join(root, 'destination')
    await mkdir(a)
    await mkdir(b)
    service = make()
    await service.load()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await service.stop()
    await rm(root, { recursive: true, force: true })
  })
  it.runIf(process.platform === 'darwin' && process.env.STUDIO_TEST_EXFAT === '1')(
    'uses a real exFAT image for exclusive commit, recovery, cancellation and races',
    async () => {
      // Keep the mount outside the directory removed by afterEach. If detach
      // fails, no recursive deletion may run against a still-mounted volume.
      const temp = await realpath(await mkdtemp(join(tmpdir(), 'studio-exfat-')))
      const image = join(temp, 'test.dmg'),
        volume = join(temp, 'volume')
      const disk = (...args: string[]) =>
        execFileSync('/usr/bin/hdiutil', args, { encoding: 'utf8' })
      let device: string | undefined
      try {
        await mkdir(volume)
        disk('create', '-size', '40m', '-fs', 'ExFAT', '-volname', 'STUDIOXFER', image)
        device = disk('attach', '-nobrowse', '-noautoopen', '-mountpoint', volume, image).split(
          /\s+/,
        )[0]
        expect(device).toMatch(/^\/dev\/disk\d+$/)
        b = join(volume, 'dest')
        await mkdir(b)
        const src = join(a, 'sample'),
          dst = join(b, 'sample')
        const original = '123456789012345678'
        await writeFile(src, original)
        await utimes(src, 1577836800, 1577836800)
        await copy()
        await wait('done')
        expect((await stat(dst)).mtimeMs).toBe(1577836800000)
        await copy()
        await decide('keep')
        await wait('done')
        expect(await readFile(dst + ' (2)', 'utf8')).toBe(original)
        await writeFile(src, 'updated')
        await copy()
        await decide('overwrite')
        await wait('done')
        expect(await readFile(dst, 'utf8')).toBe('updated')
        const large = Buffer.alloc(16 * 1024 ** 2, 0xfa)
        await writeFile(join(a, 'large'), large)
        const first = await copy(['large'])
        await wait('running')
        await action({ action: 'cancel', id: first.id })
        await wait('cancelled')
        const clean = async () =>
          expect((await readdir(b)).filter((name) => name.includes('cclink-xfer'))).toEqual([])
        await clean()
        const second = await copy(['large'])
        await wait('running')
        await service.stop()
        const partial = (await readdir(b)).find((name) => name.startsWith('.cclink-xfer-'))!
        const bytes = (await stat(join(b, partial))).size
        expect(bytes).toBeGreaterThan(0)
        expect(bytes).toBeLessThan(large.length)
        service = make()
        await service.load()
        const relay = vi.spyOn(TransferChannel.prototype, 'relay')
        await action({ action: 'resume', id: second.id })
        await wait('done')
        expect(relay.mock.calls[0][5]).toBe(bytes)
        expect((await readFile(join(b, 'large'))).equals(large)).toBe(true)
        const commit = TransferChannel.prototype.commit
        vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(async function (
          this: TransferChannel,
          ...args
        ) {
          expect(args[6]).toBeTruthy()
          await writeFile(args[3], 'racer', { flag: 'wx' })
          return commit.apply(this, args)
        })
        await copy()
        await decide('keep')
        await decide('keep')
        await wait('done')
        expect(await readFile(dst + ' (3)', 'utf8')).toBe('racer')
        expect(await readFile(dst + ' (4)', 'utf8')).toBe('updated')
        await clean()
        // A rename on exFAT can also replace a neighboring ._ file.
        const sidecar = join(b, '._sample')
        await writeFile(sidecar, 'user data')
        await writeFile(src, 'another')
        await copy()
        await decide('overwrite')
        await vi.waitFor(async () =>
          expect(['done', 'interrupted', 'blocked', 'conflict']).toContain(
            (await action({ action: 'status' })).state,
          ),
        )
        expect((await readFile(sidecar)).equals(Buffer.from('user data'))).toBe(true)
      } finally {
        await service.stop()
        if (device) disk('detach', device)
        await rm(temp, { recursive: true, force: true })
      }
    },
    30000,
  )
  it('passes arbitrary names as data, copies hidden and empty folders, leaves originals', async () => {
    const name = '-中文 \' "\n$(touch injected); $PATH'
    await mkdir(join(a, name, '空 文件夹'), { recursive: true })
    await writeFile(join(a, name, '.hidden'), '你好')
    await writeFile(join(a, 'sample'), '')
    await copy([name, 'sample'])
    const j = await wait('done')
    expect(j.total).toBe(6)
    expect(await readFile(join(b, name, '.hidden'), 'utf8')).toBe('你好')
    expect(await readdir(join(b, name, '空 文件夹'))).toEqual([])
    expect(await readFile(join(a, name, '.hidden'), 'utf8')).toBe('你好')
    expect((await stat(join(b, 'sample'))).size).toBe(0)
    expect(release).toHaveBeenCalled()
  })
  it('rejects self, descendants and directly selected symlinks', async () => {
    await mkdir(join(a, 'd'))
    await symlink(b, join(a, 'link'))
    for (const target of [a, join(a, 'd')]) {
      await copy(['d'], target)
      expect((await wait('blocked')).message).toContain('自身')
    }
    await copy(['link'])
    expect((await wait('blocked')).message).toContain('符号链接')
    expect(await readdir(b)).toEqual([])
  })
  it('skips nested links and pipes without following, with persistent partial results', async () => {
    const dir = join(a, 'project')
    await mkdir(dir)
    await writeFile(join(dir, 'script'), 'ok')
    await symlink(a, join(dir, 'cycle'))
    await symlink('/missing', join(dir, 'broken'))
    execFileSync('mkfifo', [join(dir, 'pipe')])
    await copy(['project'])
    const j = await wait('partial')
    expect(j.message).toContain('已跳过 3 个链接或特殊文件')
    for (const name of ['pipe', 'broken', 'cycle']) expect(j.message).toContain('project/' + name)
    expect(await readdir(join(b, 'project'))).toEqual(['script'])
    expect(await readFile(join(b, 'project', 'script'), 'utf8')).toBe('ok')
    await service.stop()
    service = make()
    await service.load()
    expect((await wait('partial')).message).toEqual(j.message)
  })
  it('restores ordinary permissions and mtimes after filling read-only directories', async () => {
    const time = 1577836800
    const dir = join(a, 'project')
    const script = join(dir, 'bin', 'run')
    await mkdir(join(dir, 'bin'), { recursive: true })
    await writeFile(script, '#!/bin/sh')
    const entries = [
      ['project/bin/run', 0o4755],
      ['project/bin', 0o555],
      ['project', 0o1755],
    ] as const
    for (const [name, mode] of entries) {
      await chmod(join(a, name), mode)
      await utimes(join(a, name), time, time)
    }
    try {
      await copy(['project'])
      await wait('done')
      for (const [name, mode] of entries) {
        const f = await stat(join(b, name))
        expect(f.mode & 0o7777).toBe(mode & 0o777)
        expect(f.mtimeMs).toBe(time * 1000)
      }
    } finally {
      for (const base of [a, b]) await chmod(join(base, 'project/bin'), 0o755).catch(() => {})
    }
  })
  it('merges into an existing directory without changing its mode or date', async () => {
    const old = join(b, 'folder')
    await mkdir(old)
    await chmod(old, 0o751)
    await utimes(old, 1234567890, 1234567890)
    await mkdir(join(a, 'folder'))
    await writeFile(join(a, 'folder', 'file'), 'new')
    await copy(['folder'])
    await decide('overwrite')
    await wait('done')
    const d = await stat(old)
    expect(d.mode & 0o777).toBe(0o751)
    expect(d.mtimeMs).toBe(1234567890000)
    expect(await readFile(join(old, 'file'), 'utf8')).toBe('new')
  })
  it('does not start streaming on an unsupported volume', async () => {
    await writeFile(join(a, 'sample'), 'data')
    vi.spyOn(TransferChannel.prototype, 'strategy').mockRejectedValueOnce(
      new TransferError('unsupported'),
    )
    const relay = vi.spyOn(TransferChannel.prototype, 'relay')
    await copy()
    expect((await wait('blocked')).message).toContain('目标卷不支持')
    expect(relay).not.toHaveBeenCalled()
    expect(await readdir(b)).toEqual([])
  })
  it('cleans an owned reservation on commit failure, leaves a later arrival alone', async () => {
    await writeFile(join(a, 'sample'), 'data')
    vi.spyOn(TransferChannel.prototype, 'strategy').mockResolvedValue('reserve')
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(
      async (_p, _id, _size, to, _replace, _item, token) => {
        expect(token).toBeTruthy()
        await writeFile(to, token!, { flag: 'wx' })
        throw new TransferError('io')
      },
    )
    const { id } = await copy()
    await wait('interrupted')
    const dst = join(b, 'sample')
    await vi.waitFor(async () => expect(await readdir(b)).not.toContain('sample'))
    await writeFile(dst, 'new')
    await action({ action: 'cancel', id })
    expect(await readFile(dst, 'utf8')).toBe('new')
  })
  it.each([true, false])(
    'recovers a journaled reservation only when its token matches (%s)',
    async (owned) => {
      const { id } = await interrupt()
      await service.stop()
      const state = join(root, 'profile', 'transfers.json')
      const saved = JSON.parse(await readFile(state, 'utf8'))
      const token = randomUUID()
      saved.jobs[0].part.token = token
      saved.jobs[0].state = 'verifying'
      await writeFile(state, JSON.stringify(saved))
      const other = randomUUID()
      const dst = join(b, 'sample')
      await writeFile(dst, owned ? token : other)
      service = make()
      await service.load()
      await vi.waitFor(async () =>
        expect(JSON.parse(await readFile(state, 'utf8')).jobs[0].part.token).toBeUndefined(),
      )
      await action({ action: 'cancel', id })
      if (owned) expect(await readdir(b)).toEqual([])
      else expect(await readFile(dst, 'utf8')).toBe(other)
    },
  )
  it.each(['keep', 'overwrite', 'skip'] as const)('applies %s across a batch', async (policy) => {
    for (const name of ['a', 'b']) {
      await writeFile(join(a, name), 'new')
      await writeFile(join(b, name), 'old')
    }
    await copy(['a', 'b'])
    await decide(policy, true)
    await wait(policy === 'skip' ? 'skipped' : 'done')
    for (const name of ['a', 'b']) {
      expect(await readFile(join(b, name), 'utf8')).toBe(policy === 'overwrite' ? 'new' : 'old')
      if (policy === 'keep') expect(await readFile(join(b, name + ' (2)'), 'utf8')).toBe('new')
    }
  })
  it('never clobbers a concurrent arrival, even after a keep-both choice', async () => {
    await writeFile(join(a, 'sample'), 'new')
    await writeFile(join(b, 'sample'), 'old')
    const commit = TransferChannel.prototype.commit
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(async function (
      this: TransferChannel,
      ...args
    ) {
      await writeFile(args[3], 'racer')
      return commit.apply(this, args)
    })
    await copy()
    await decide('keep')
    await decide('skip')
    await wait('skipped')
    expect(await readFile(join(b, 'sample (2)'), 'utf8')).toBe('racer')
    expect(await readdir(b)).toHaveLength(2)
  })
  it('does not publish a modified temporary file between verification and commit', async () => {
    await writeFile(join(a, 'sample'), 'new')
    await writeFile(join(b, 'sample'), 'old')
    const commit = TransferChannel.prototype.commit
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(async function (
      this: TransferChannel,
      ...args
    ) {
      await writeFile(args[0], 'bad')
      return commit.apply(this, args)
    })
    await copy()
    await decide('overwrite')
    await wait('changed')
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe('old')
  })
  it('checks the whole directory size and rejects low free space', async () => {
    await mkdir(join(a, 'd'))
    for (const name of ['1', '2']) await writeFile(join(a, 'd', name), '123456')
    vi.spyOn(TransferChannel.prototype, 'space').mockResolvedValueOnce({
      free: 10,
      ancestors: ['target'],
    })
    await copy(['d'])
    expect((await wait('blocked')).message).toContain('还差')
    expect(await readdir(b)).toEqual([])
  })
  it('keeps an existing destination when a write fails, cancels only its own part', async () => {
    await writeFile(join(a, 'sample'), 'source')
    await writeFile(join(b, 'sample'), 'original')
    vi.spyOn(TransferChannel.prototype, 'relay').mockRejectedValueOnce(new TransferError('full'))
    const { id } = await copy()
    await decide('overwrite')
    expect((await wait('interrupted')).message).toContain('已满')
    await writeFile(join(b, '.cclink-xfer-other.part'), 'user')
    await action({ action: 'cancel', id })
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe('original')
    expect(await readdir(b)).toHaveLength(2)
  })
  it('binds overwrite to the version shown in the conflict dialog', async () => {
    await writeFile(join(a, 'sample'), 'source')
    const dst = join(b, 'sample')
    await writeFile(dst, 'old')
    await copy()
    const j = await wait('conflict')
    await rename(dst, dst + '.old')
    await writeFile(dst, 'new arrival')
    await action({
      action: 'resolve',
      id: j.id,
      policy: 'overwrite',
      conflict: j.conflict!.id,
      all: true,
    })
    await vi.waitFor(async () =>
      expect(['done', 'conflict']).toContain((await action({ action: 'status' })).state),
    )
    expect(await readFile(dst, 'utf8')).toBe('new arrival')
    await wait('conflict')
  })
  it('rechecks in-place edits to an overwrite target before commit', async () => {
    const dst = join(b, 'sample')
    await writeFile(join(a, 'sample'), 'source')
    await writeFile(dst, 'old')
    const commit = TransferChannel.prototype.commit
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(async function (
      this: TransferChannel,
      ...args
    ) {
      await writeFile(dst, 'edited')
      return commit.apply(this, args)
    })
    await copy()
    await decide('overwrite')
    await vi.waitFor(async () =>
      expect(['done', 'conflict']).toContain((await action({ action: 'status' })).state),
    )
    expect(await readFile(dst, 'utf8')).toBe('edited')
    await wait('conflict')
  })
  it('refuses to merge children into a substituted parent', async () => {
    for (const dir of [a, b]) {
      await mkdir(join(dir, 'sample'))
      await writeFile(join(dir, 'sample', 'file'), dir)
    }
    await copy()
    await decide('overwrite')
    await wait('conflict')
    await rename(join(b, 'sample'), join(b, 'original'))
    await mkdir(join(b, 'sample'))
    await writeFile(join(b, 'sample', 'file'), 'other')
    await decide('overwrite')
    await vi.waitFor(async () =>
      expect(['interrupted', 'done', 'conflict']).toContain(
        (await action({ action: 'status' })).state,
      ),
    )
    expect(await readFile(join(b, 'sample', 'file'), 'utf8')).toBe('other')
  })
  it('keeps both names within 255 UTF-8 bytes', async () => {
    const name = 'a'.repeat(251) + '.txt'
    for (const dir of [a, b]) await writeFile(join(dir, name), dir)
    await copy([name])
    await decide('keep')
    await wait('done')
    expect(await readFile(join(b, 'a'.repeat(247) + ' (2).txt'), 'utf8')).toBe(a)
    expect(await readFile(join(b, name), 'utf8')).toBe(b)
  })
  it('notices content changing during read even with restored size and mtime', async () => {
    const src = join(a, 'sample')
    await writeFile(src, 'original')
    await utimes(src, 1234567890, 1234567890)
    const relay = TransferChannel.prototype.relay
    vi.spyOn(TransferChannel.prototype, 'relay').mockImplementationOnce(async function (
      this: TransferChannel,
      ...args
    ) {
      const result = await relay.apply(this, args)
      await writeFile(src, 'replaced')
      await utimes(src, 1234567890, 1234567890)
      return result
    })
    await copy()
    await vi.waitFor(async () =>
      expect(['changed', 'done']).toContain((await action({ action: 'status' })).state),
    )
    expect(await readdir(b)).not.toContain('sample')
    await wait('changed')
  })
  it('can retry a failed resolve save without running an unconfirmed overwrite', async () => {
    for (const dir of [a, b]) await writeFile(join(dir, 'sample'), dir)
    await copy()
    const j = await wait('conflict')
    await vi.waitFor(() => expect(service['running']).toBeUndefined())
    const profile = join(root, 'profile')
    await rename(profile, profile + '.before')
    await writeFile(profile, 'unwritable')
    expect(
      (
        await service.handle({
          action: 'resolve',
          id: j.id,
          policy: 'overwrite',
          conflict: j.conflict!.id,
          all: true,
        })
      ).ok,
    ).toBe(false)
    expect((await action({ action: 'status' })).state).toBe('conflict')
    await rm(profile)
    await rename(profile + '.before', profile)
    await decide('skip')
    await wait('skipped')
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe(b)
  })
  it('accepts new work while preserving a damaged history', async () => {
    await service.stop()
    const dir = join(root, 'profile')
    await mkdir(dir)
    await writeFile(join(dir, 'transfers.json'), '{broken')
    service = make()
    await service.load()
    await writeFile(join(a, 'sample'), 'ok')
    await copy()
    await wait('done')
    const backup = (await readdir(dir)).find((f) => f.includes('corrupt'))
    expect(await readFile(join(dir, backup!), 'utf8')).toBe('{broken')
  })
  it('does not expose a live conflict after cancellation wins a commit collision', async () => {
    await writeFile(join(a, 'sample'), 'ok')
    let unblock!: () => void
    const gate = new Promise<void>((r) => {
      unblock = r
    })
    const mock = vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(async () => {
      await gate
      return 0
    })
    const j = await copy()
    await vi.waitFor(() => expect(mock).toHaveBeenCalled())
    const cancel = action({ action: 'cancel', id: j.id })
    unblock()
    const end = await cancel
    expect(end.state).toBe('cancelled')
    expect(end.conflict).toBeUndefined()
  })
  it('handles banners and valid-looking JSON from a login script', async () => {
    await service.stop()
    service = new HostFileTransferService(join(root, 'profile'), () => ({
      command: '/bin/sh',
      args: ['-c', 'printf "hello\\n1\\n"; exec /bin/sh -c "$0"'],
    }))
    const result = await service.handle({ action: 'list', host: remote, path: a })
    expect(result.ok && result.folder?.path).toBe(a)
  })
  it('reports invalid filename encoding instead of a network outage', async () => {
    // APFS rejects invalid names at creation. Exercise the peer's decoder with
    // the raw bytes a Linux readdir can return.
    const script = peerProgram.replace('text($name)', 'text(chr(255))')
    await writeFile(join(a, 'sample'), 'test')
    await service.stop()
    service = new HostFileTransferService(join(root, 'profile'), () => ({
      command: '/bin/sh',
      args: ['-c', 'exec /usr/bin/perl -e "$0"', script],
    }))
    const r = await service.handle({ action: 'list', host: remote, path: a })
    expect(!r.ok && r.message).toContain('编码')
  })
  it('persists cleanup and the changed state when restart fails', async () => {
    const { id } = await interrupt()
    await rm(join(a, 'sample'))
    await action({ action: 'resume', id })
    await wait('changed')
    await vi.waitFor(() => expect(service['running']).toBeUndefined())
    await service.handle({ action: 'restart', id })
    await service.stop()
    service = make()
    await service.load()
    expect((await action({ action: 'status' })).state).toBe('changed')
    expect(service['jobs'][0].part).toBeUndefined()
  })
  it('keeps running after a slow disk takes longer than a metadata deadline', async () => {
    const q = new AbortController()
    const peer = new TransferChannel(
      local,
      () => {
        throw Error()
      },
      q.signal,
    )
    try {
      await peer.list(a)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const probe = peer.strategy(a)
      vi.advanceTimersByTime(61000)
      await expect(probe).resolves.toBe('link')
    } finally {
      vi.useRealTimers()
      await peer.close()
    }
  })
  it('does not restart queued work with an edited host', async () => {
    let changed = false
    const launch = () =>
      changed ? { command: '/bin/false', args: [] } : { command: '/bin/sh', args: ['-c'] }
    await service.stop()
    service = new HostFileTransferService(join(root, 'profile'), launch)
    for (const dir of [a, b]) await writeFile(join(dir, 'sample'), dir)
    const j = await copy()
    await wait('conflict')
    changed = true
    await decide('overwrite')
    expect((await wait('blocked')).message).toContain('主机')
    await action({ action: 'cancel', id: j.id })
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe(b)
  })
  it('bounds checkpoint writes for many files and replays a crash mid-batch', async () => {
    const folder = join(a, 'sample')
    await mkdir(folder)
    for (let i = 0; i < 128; i++) await writeFile(join(folder, String(i)), 'x')
    const profile = join(root, 'profile')
    const relay = TransferChannel.prototype.relay
    let seen = 0
    const backup = join(root, 'saved')
    vi.spyOn(TransferChannel.prototype, 'relay').mockImplementation(async function (
      this: TransferChannel,
      ...args
    ) {
      if (++seen === 66) {
        await cp(profile, backup, { recursive: true })
        throw new TransferError('offline')
      }
      return relay.apply(this, args)
    })
    const { id } = await copy()
    await wait('interrupted')
    await service.stop()
    await rename(profile, profile + '.old')
    const log = join(backup, (await readdir(backup)).find((f) => f.endsWith('.log'))!)
    expect((await stat(log)).size).toBeLessThan(200000)
    await writeFile(log, '{"torn":', { flag: 'a' })
    await rename(backup, profile)
    service = make()
    await service.load()
    expect((await wait('interrupted')).offset).toBe(65)
    await action({ action: 'resume', id })
    await wait('done')
    expect(await readdir(join(b, 'sample'))).toHaveLength(128)
    expect(seen).toBe(129)
    await service.stop()
    expect((await readdir(profile)).filter((n) => n.endsWith('.log'))).toEqual([])
  })
  it('keeps case and normalization collisions separate when requested', async () => {
    const name = '中文É.txt'
    const other = name.toLowerCase().normalize('NFD')
    await writeFile(join(a, name), 'copy')
    await writeFile(join(b, other), 'old')
    const alias = await stat(join(b, name)).catch(() => null)
    await copy([name])
    if (alias) await decide('keep')
    await wait('done')
    expect(await readFile(join(b, other), 'utf8')).toBe('old')
    expect(await readFile(join(b, alias ? '中文É (2).txt' : name), 'utf8')).toBe('copy')
  })
  it('does not apply an overwrite-all to a changed target after a crash at a conflict', async () => {
    for (const dir of [a, b])
      for (const name of ['sample', 'next']) await writeFile(join(dir, name), dir)
    const commit = TransferChannel.prototype.commit
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementation(async function (
      this: TransferChannel,
      ...args
    ) {
      if (args[3] === join(b, 'next')) {
        await rename(args[3], args[3] + '.old')
        await writeFile(args[3], 'racer')
      }
      return commit.apply(this, args)
    })
    const { id } = await copy(['sample', 'next'])
    await decide('overwrite', true)
    await wait('conflict')
    vi.restoreAllMocks()
    await service.stop()
    service = make()
    await service.load()
    await action({ action: 'resume', id })
    await vi.waitFor(async () =>
      expect(['done', 'conflict']).toContain((await action({ action: 'status' })).state),
    )
    expect(await readFile(join(b, 'next'), 'utf8')).toBe('racer')
  })
  it('accepts one concurrent decision and runs the next batch', async () => {
    for (const dir of [a, b]) await writeFile(join(dir, 'sample'), dir)
    await copy()
    const j = await wait('conflict')
    const q = {
      action: 'resolve' as const,
      policy: 'skip' as const,
      all: false,
      id: j.id,
      conflict: j.conflict!.id,
    }
    const result = await Promise.all([service.handle(q), service.handle(q)])
    expect(result.filter((r) => r.ok)).toHaveLength(1)
    await wait('skipped')
    await writeFile(join(a, 'next'), 'ok')
    await copy(['next'])
    await wait('done')
  })
  it('does not restore a restarted smaller source as corrupt history', async () => {
    const { id } = await interrupt()
    await writeFile(join(a, 'sample'), 'x')
    await action({ action: 'resume', id })
    await wait('changed')
    await action({ action: 'restart', id })
    await wait('done')
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe('x')
  })
  it('can restart when the selected directory changed before it was created', async () => {
    await mkdir(join(a, 'sample'))
    await mkdir(join(b, 'sample'))
    await copy()
    await wait('conflict')
    await writeFile(join(a, 'sample', 'added'), 'new')
    await decide('keep')
    const changed = await wait('changed')
    const result = await service.handle({ action: 'restart', id: changed.id })
    expect(result.ok).toBe(true)
    await decide('keep')
    await wait('done')
    expect(await readFile(join(b, 'sample (2)', 'added'), 'utf8')).toBe('new')
  })
  it('returns completed when cancellation arrives during a successful last commit', async () => {
    await writeFile(join(a, 'sample'), 'source')
    const commit = TransferChannel.prototype.commit
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let published = false
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementationOnce(async function (
      this: TransferChannel,
      ...args
    ) {
      const result = await commit.apply(this, args)
      published = true
      await gate
      return result
    })
    const { id } = await copy()
    await vi.waitFor(() => expect(published).toBe(true))
    const cancel = action({ action: 'cancel', id })
    release()
    expect((await cancel).state).toBe('done')
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe('source')
  })
  it('serializes a cancel with startup reservation recovery', async () => {
    const { id } = await interrupt()
    await service.stop()
    const record = join(root, 'profile', 'transfers.json')
    const data = JSON.parse(await readFile(record, 'utf8'))
    const token = randomUUID()
    data.jobs[0].part.token = token
    await writeFile(record, JSON.stringify(data))
    await writeFile(join(b, 'sample'), token)
    const unreserve = vi.spyOn(TransferChannel.prototype, 'unreserve')
    service = make()
    await service.load()
    await action({ action: 'cancel', id })
    expect(unreserve).toHaveBeenCalledTimes(1)
    expect(await readdir(b)).toEqual([])
  })
  it('prevents overwriting a new arrival on resume after a lost publication reply', async () => {
    for (const name of ['sample', 'last']) await writeFile(join(a, name), 'source')
    await writeFile(join(b, 'sample'), 'old')
    const commit = TransferChannel.prototype.commit
    vi.spyOn(TransferChannel.prototype, 'commit').mockImplementation(async function (
      this: TransferChannel,
      ...args
    ) {
      const result = await commit.apply(this, args)
      if (args[3] === join(b, 'last')) {
        await writeFile(args[3], 'user edit')
        throw new TransferError('offline')
      }
      return result
    })
    const { id } = await copy(['sample', 'last'])
    await decide('overwrite', true)
    await wait('interrupted')
    vi.restoreAllMocks()
    await action({ action: 'resume', id })
    await vi.waitFor(async () =>
      expect(['done', 'conflict']).toContain((await action({ action: 'status' })).state),
    )
    expect(await readFile(join(b, 'last'), 'utf8')).toBe('user edit')
  })
  it('leaves unrelated log files in the profile alone', async () => {
    const profile = join(root, 'profile')
    await mkdir(profile)
    const old = join(profile, 'transfers.json.log')
    await writeFile(old, 'keep')
    await writeFile(join(a, 'sample'), 'data')
    await copy()
    await wait('done')
    await service.stop()
    expect(await readFile(old, 'utf8')).toBe('keep')
  })
  it('shows recursive payload bytes in folder conflicts, excluding siblings', async () => {
    await mkdir(join(a, 'sample', 'nested'), { recursive: true })
    await mkdir(join(b, 'sample'))
    await writeFile(join(a, 'sample', 'nested', 'file'), 'abc')
    await writeFile(join(a, 'outside'), 'not part of the folder')
    await copy(['sample', 'outside'])
    expect((await wait('conflict')).conflict?.size).toBe(3)
  })
  async function interrupt() {
    await writeFile(join(a, 'sample'), '0123456789')
    vi.spyOn(TransferChannel.prototype, 'relay').mockImplementationOnce(
      async (_p, _f, _d, part) => {
        await writeFile(part, '01234')
        throw new TransferError('offline')
      },
    )
    const { id } = await copy()
    await wait('interrupted')
    await service.stop()
    service = make()
    await service.load()
    await wait('interrupted')
    return { id, part: join(b, (await readdir(b))[0]) }
  }
  it('resumes from real length and hashes the prefix too', async () => {
    const { id, part } = await interrupt()
    await writeFile(part, 'XXX')
    await action({ action: 'resume', id })
    expect((await wait('changed')).message).toContain('完整性')
    expect(await readdir(b)).toHaveLength(1)
    await action({ action: 'restart', id })
    await wait('done')
    expect(await readFile(join(b, 'sample'), 'utf8')).toBe('0123456789')
  })
  it('detects same-length source replacement and refuses to unlink a replaced part', async () => {
    const { id, part } = await interrupt()
    await writeFile(join(a, 'sample'), '1234567890')
    await action({ action: 'resume', id })
    expect((await wait('changed')).message).toContain('源文件')
    await rename(part, part + '.old')
    await writeFile(part, 'user')
    expect((await action({ action: 'cancel', id })).message).toContain(part)
    expect(await readFile(part, 'utf8')).toBe('user')
  })
  it('cancels active children, and restores interrupted work from disk', async () => {
    const f = await open(join(a, 'sample'), 'w')
    await f.close()
    await truncate(join(a, 'sample'), 64 * 1024 ** 2)
    const { id } = await copy()
    await wait('running')
    await service.stop()
    service = make()
    await service.load()
    await wait('interrupted')
    await action({ action: 'resume', id })
    await wait('running')
    expect((await action({ action: 'cancel', id })).state).toBe('cancelled')
    expect(await readdir(b)).toEqual([])
  })
})
it('rejects unscoped, malformed and oversized IPC', () => {
  const list = { action: 'list', host: local, path: '/home' }
  for (const bad of [
    { ...list, host: 'android:abc' },
    { ...list, path: 'relative' },
    { ...list, path: '/a/../b' },
    { ...list, path: '/a\0b' },
    { ...list, command: 'ssh' },
    { ...list, action: 'mkdir', name: 'a/b' },
    {
      action: 'copy',
      from: { host: local, path: '/a' },
      to: { host: local, path: '/b' },
      names: Array.from({ length: 257 }, (_, i) => String(i)),
      targetSide: 'left',
    },
  ]) {
    expect(() => hostsIpc.transfer.parseArgs([bad])).toThrow()
  }
  expect(() => hostsIpc.transfer.parseArgs([list, 1])).toThrow()
})
it('classifies SSH failures without echoing stderr', () => {
  for (const [error, code] of [
    ['Connection refused', 'login'],
    ['Permission denied (publickey)', 'auth'],
    ['Host key verification failed', 'fingerprint'],
    ['REMOTE HOST IDENTIFICATION HAS CHANGED', 'changedKey'],
    ['Connection timed out', 'offline'],
  ]) {
    const e = connectionError(error + ' private-data')
    expect(e.code).toBe(code)
    expect(e.message).not.toContain('private-data')
  }
})
