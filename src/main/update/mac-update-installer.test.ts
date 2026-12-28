import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

const commands = vi.hoisted(() => ({ run: vi.fn(), spawn: vi.fn() }))
vi.mock('node:child_process', () => {
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: commands.run })
  return { execFile, spawn: commands.spawn }
})
import { MacDmgVerifier } from './mac-dmg-verifier'
import { MacUpdateInstaller } from './mac-update-installer'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  await Promise.all(roots.splice(0).map((path) => fs.rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'cclink-install-test-')))
  roots.push(root)
  const currentAppBundlePath = join(root, 'Studio.app')
  const helperPath = join(root, 'helper')
  const dmgPath = join(root, 'update.dmg')
  await fs.mkdir(currentAppBundlePath)
  await fs.writeFile(helperPath, 'helper')
  await fs.writeFile(dmgPath, 'dmg')
  commands.run.mockResolvedValue({
    stdout: '',
    stderr:
      'Identifier=com.cclink.studio\nTeamIdentifier=H4NAWHF52C\nAuthority=Developer ID Application: Example',
  })
  const stage = vi.fn(async (_input, destination: string) => {
    await fs.mkdir(destination)
    return 'H4NAWHF52C'
  })
  const cacheRoot = join(root, 'updates')
  const installer = new MacUpdateInstaller({
    currentAppBundlePath,
    helperPath,
    currentVersion: '1.0.0',
    cacheRoot,
    verifier: Object.assign(new MacDmgVerifier({ currentAppBundlePath }), { stage }),
  })
  return { root, installer, stage, input: { dmgPath, expectedVersion: '1.1.0' }, cacheRoot }
}

describe('MacUpdateInstaller local transaction boundaries', () => {
  it('requires an official publisher and a matching signed helper to expose installation', async () => {
    const { installer } = await fixture()
    expect(await installer.isAvailable()).toBe(true)
    commands.run.mockResolvedValueOnce({
      stdout: '',
      stderr: 'TeamIdentifier=not set\nSignature=adhoc',
    })
    expect(await installer.isAvailable()).toBe(false)
  })

  it('stages privately next to the target and removes only that transaction when cancelled', async () => {
    const { root, installer, stage, input, cacheRoot } = await fixture()
    const staged = await installer.stage(input)
    const candidate = stage.mock.calls[0][1]
    expect(candidate).toMatch(/\.cclink-update-[0-9a-f-]+\/candidate\.app$/)
    expect((await fs.stat(join(candidate, '..'))).mode & 0o077).toBe(0)
    const nonce = (await fs.readdir(join(cacheRoot, 'installations')))[0]
    const record = JSON.parse(
      await fs.readFile(join(cacheRoot, 'installations', nonce, 'transaction.json'), 'utf8'),
    )
    expect(record.parentPid).toBe(process.pid)
    expect(record.targetPath).toBe(join(root, 'Studio.app'))
    await staged.cancel()
    await expect(fs.stat(candidate)).rejects.toThrow()
    expect((await fs.stat(record.targetPath)).isDirectory()).toBe(true)
  })

  it('does not follow a symlink installation path', async () => {
    const { root, input, cacheRoot } = await fixture()
    await fs.symlink(join(root, 'Studio.app'), join(root, 'Link.app'))
    const installer = new MacUpdateInstaller({
      currentAppBundlePath: join(root, 'Link.app'),
      currentVersion: '1.0.0',
      cacheRoot,
      helperPath: join(root, 'helper'),
      verifier: {} as never,
    })
    await expect(installer.stage(input)).rejects.toMatchObject({ code: 'install_blocked' })
    expect(commands.spawn).not.toHaveBeenCalled()
  })

  it('removes a partially copied application when staging fails', async () => {
    const { root, stage, installer, input, cacheRoot } = await fixture()
    stage.mockImplementationOnce(async (_input, candidate: string) => {
      const resources = join(candidate, 'Contents', 'Resources')
      await fs.mkdir(resources, { recursive: true })
      await fs.writeFile(join(resources, 'app.asar'), 'partial')
      throw new Error('copy interrupted')
    })
    await expect(installer.stage(input)).rejects.toThrow('copy interrupted')
    expect((await fs.readdir(root)).filter((name) => name.startsWith('.cclink-update-'))).toEqual(
      [],
    )
    expect(await fs.readdir(join(cacheRoot, 'installations'))).toEqual([])
    expect((await fs.stat(join(root, 'Studio.app'))).isDirectory()).toBe(true)
  })

  it('only commits after a matching native-helper readiness receipt', async () => {
    const { installer, input, cacheRoot } = await fixture()
    const child = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      unref: vi.fn(),
    })
    commands.spawn.mockImplementation((_helper, args) => {
      void (async () => {
        const record = JSON.parse(await fs.readFile(join(args[0], 'transaction.json'), 'utf8'))
        await fs.writeFile(join(args[0], 'ready.json'), JSON.stringify({ nonce: record.nonce }), {
          mode: 0o600,
        })
      })()
      return child
    })
    const staged = await installer.stage(input)
    await expect(staged.commit()).rejects.toThrow('Invalid install commit')
    await staged.arm()
    await staged.commit()
    const nonce = (await fs.readdir(join(cacheRoot, 'installations')))[0]
    expect(
      JSON.parse(await fs.readFile(join(cacheRoot, 'installations', nonce, 'commit.json'), 'utf8'))
        .nonce,
    ).toBe(nonce)
  })

  it('binds startup acknowledgements to the local transaction, actual path and running version', async () => {
    const { installer, input, cacheRoot, root } = await fixture()
    const staged = await installer.stage(input)
    const nonce = (await fs.readdir(join(cacheRoot, 'installations')))[0]
    await expect(installer.acknowledgeStartup([`--cclink-update=${nonce}`])).rejects.toThrow(
      'receipt mismatch',
    )
    const next = new MacUpdateInstaller({
      currentAppBundlePath: join(root, 'Studio.app'),
      helperPath: join(root, 'helper'),
      currentVersion: '1.1.0',
      cacheRoot,
      verifier: {} as never,
    })
    await fs.writeFile(
      join(cacheRoot, 'installations', nonce, 'result.json'),
      JSON.stringify({ status: 'succeeded' }),
      { mode: 0o600 },
    )
    expect(await next.acknowledgeStartup(['--cclink-update=invalid'])).toBe(false)
    expect(await next.acknowledgeStartup([`--cclink-update=${nonce}`])).toBe(true)
    expect(
      JSON.parse(
        await fs.readFile(join(cacheRoot, 'installations', nonce, 'started.json'), 'utf8'),
      ),
    ).toMatchObject({ nonce, version: '1.1.0', pid: process.pid })
    await staged.cancel()
  })
})

describe('MacUpdateInstaller backup rotation', () => {
  async function history() {
    const { root, installer, cacheRoot } = await fixture()
    expect(await installer.isAvailable()).toBe(true)
    async function transaction(currentVersion: string, targetVersion: string, cancelled = false) {
      const nonce = randomUUID()
      const receipt = join(cacheRoot, 'installations', nonce)
      const stage = join(root, `.cclink-update-${nonce}`)
      const candidate = join(stage, 'candidate.app')
      await fs.mkdir(receipt, { recursive: true, mode: 0o700 })
      await fs.mkdir(stage, { mode: 0o700 })
      await fs.mkdir(candidate)
      const write = (name: string, record: object) =>
        fs.writeFile(join(receipt, name + '.json'), JSON.stringify(record), { mode: 0o600 })
      const data = {
        nonce,
        currentVersion,
        targetVersion,
        teamId: 'H4NAWHF52C',
        targetPath: join(root, 'Studio.app'),
        candidatePath: candidate,
      }
      await write('transaction', data)
      if (cancelled) {
        await write('cancel', { nonce })
        await write('worker', { pid: process.pid })
      } else {
        await write('commit', { nonce })
        await write('swapped', { nonce })
        await write('launched', { nonce, pid: 10 })
        await write('started', { nonce, pid: 10, version: targetVersion })
        await write('result', { status: 'succeeded' })
      }
      return { stage, candidate, receipt, write, data }
    }
    return { installer, root, transaction }
  }

  it('keeps the signed rollback app for the running version and removes only superseded copies', async () => {
    const { installer, root, transaction } = await history()
    const keep = await transaction('0.3.10', '1.0.0')
    const old = await transaction('0.3.9', '0.3.10')
    const older = await transaction('0.3.1', '0.3.9')
    const unrelated = join(older.stage, 'unrelated')
    await fs.writeFile(unrelated, 'keep')
    await installer.cleanupBackups()
    await installer.cleanupBackups()
    await expect(fs.stat(old.stage)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.stat(older.candidate)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(unrelated, 'utf8')).toBe('keep')
    for (const path of [old.receipt, keep.candidate, join(root, 'Studio.app')])
      expect((await fs.stat(path)).isDirectory()).toBe(true)
    expect(commands.run).toHaveBeenCalledWith(
      '/usr/bin/codesign',
      [
        '--verify',
        '--strict',
        '-R',
        expect.stringContaining('info[CFBundleShortVersionString] = "0.3.9"'),
        old.candidate,
      ],
      expect.anything(),
    )
  })

  it('requires a confirmed, verifiable replacement before deleting an older backup', async () => {
    const { installer, transaction } = await history()
    const old = await transaction('0.3.9', '0.3.10')
    await installer.cleanupBackups()
    const keep = await transaction('0.3.10', '1.0.0')
    commands.run.mockRejectedValueOnce(new Error('bad signature'))
    await expect(installer.cleanupBackups()).rejects.toThrow('bad signature')
    expect((await fs.stat(old.candidate)).isDirectory()).toBe(true)
    expect((await fs.stat(keep.candidate)).isDirectory()).toBe(true)
    commands.run.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('unexpected publisher'))
    await installer.cleanupBackups()
    expect((await fs.stat(old.candidate)).isDirectory()).toBe(true)
  })

  it('leaves the old copy for the next startup if shutdown begins during signature checks', async () => {
    const { installer, transaction } = await history()
    await transaction('0.3.10', '1.0.0')
    const old = await transaction('0.3.9', '0.3.10')
    const controller = new AbortController()
    commands.run.mockResolvedValueOnce({}).mockImplementationOnce(async () => controller.abort())
    await installer.cleanupBackups(controller.signal)
    expect(controller.signal.aborted).toBe(true)
    expect((await fs.stat(old.candidate)).isDirectory()).toBe(true)
    await installer.cleanupBackups()
    await expect(fs.stat(old.stage)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not choose between conflicting rollback records for the running version', async () => {
    const { installer, transaction } = await history()
    const first = await transaction('0.3.10', '1.0.0')
    const second = await transaction('0.3.11', '1.0.0')
    const old = await transaction('0.3.9', '0.3.10')
    await installer.cleanupBackups()
    for (const item of [first, second, old])
      expect((await fs.stat(item.candidate)).isDirectory()).toBe(true)
  })

  it('preserves active, failed, ambiguous, redirected and untrusted transactions', async () => {
    const { installer, transaction, root } = await history()
    await transaction('0.3.10', '1.0.0')
    const previous = () => transaction('0.3.9', '0.3.10')
    const pending = await previous()
    await fs.unlink(join(pending.receipt, 'result.json'))
    const failed = await previous()
    await failed.write('result', { status: 'recovery_required' })
    const other = await previous()
    await other.write('transaction', { ...other.data, targetPath: join(root, 'Other.app') })
    const redirect = await previous()
    await redirect.write('transaction', { ...redirect.data, candidatePath: other.candidate })
    const invalid = await previous()
    await invalid.write('started', { nonce: invalid.data.nonce, pid: 28, version: '0.3.10' })
    const exposed = await previous()
    await fs.chmod(exposed.stage, 0o755)
    const linked = await previous()
    await fs.rename(linked.stage, join(root, 'elsewhere'))
    await fs.symlink(join(root, 'elsewhere'), linked.stage)
    const future = await transaction('1.0.0', '1.1.0')
    await installer.cleanupBackups()
    for (const item of [pending, failed, other, redirect, invalid, exposed, linked, future])
      expect((await fs.stat(item.candidate)).isDirectory()).toBe(true)
  })

  it('only removes cancelled staging copies after worker exit and before any commit', async () => {
    const { installer, transaction } = await history()
    await transaction('0.3.10', '1.0.0')
    const cancelled = await transaction('0.3.9', '0.3.10', true)
    const committed = await transaction('0.3.9', '0.3.10', true)
    await committed.write('commit', { nonce: committed.data.nonce })
    await installer.cleanupBackups()
    expect((await fs.stat(cancelled.candidate)).isDirectory()).toBe(true)
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('worker exited'), { code: 'ESRCH' })
    })
    await installer.cleanupBackups()
    expect(probe).toHaveBeenCalledWith(process.pid, 0)
    await expect(fs.stat(cancelled.stage)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await fs.stat(committed.candidate)).isDirectory()).toBe(true)
  })
})

describe('automatic replacement needs positive trust', () => {
  it.each(['unofficial', 'unknown'])('refuses %s before touching the candidate', async (trust) => {
    const { installer, stage, input } = await fixture()
    if (trust === 'unofficial')
      commands.run.mockResolvedValueOnce({ stdout: '', stderr: 'Signature=adhoc' })
    else commands.run.mockRejectedValueOnce(Object.assign(Error(), { code: 'ETIMEDOUT' }))
    await expect(installer.stage(input)).rejects.toMatchObject({ code: 'install_blocked' })
    expect(stage).not.toHaveBeenCalled()
    expect(commands.spawn).not.toHaveBeenCalled()
  })
})
