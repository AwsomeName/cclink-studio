import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  InstallError,
  UserAppInstaller,
  type RunCommand,
  type UserAppRelease,
} from './user-app-installer'

const IMAGE = Buffer.from('pretend this is a signed Blender disk image')

function release(overrides: Partial<UserAppRelease> = {}): UserAppRelease {
  return {
    toolId: 'blender',
    version: '5.3.0',
    url: 'https://download.blender.org/release/Blender5.3/blender-5.3.0-macos-arm64.dmg',
    sha256: createHash('sha256').update(IMAGE).digest('hex'),
    sizeBytes: IMAGE.length,
    appName: 'Blender.app',
    teamId: '68UA947AUU',
    ...overrides,
  }
}

let root: string
let apps: string
let stateDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'user-app-installer-'))
  apps = join(root, 'Applications')
  stateDir = join(root, 'state')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** hdiutil "mounts" by creating the app in the mount point; ditto copies a marker file. */
function commands(
  team = '68UA947AUU',
  overrides: Record<string, () => never> = {},
): {
  run: RunCommand
  calls: string[][]
} {
  const calls: string[][] = []
  const run: RunCommand = async (executable, args) => {
    calls.push([executable, ...args])
    const name = executable.split('/').pop()!
    if (overrides[name]) overrides[name]()
    if (name === 'hdiutil' && args[0] === 'attach') {
      const mount = args[args.indexOf('-mountpoint') + 1]
      await mkdir(join(mount, 'Blender.app', 'Contents'), { recursive: true })
      await writeFile(join(mount, 'Blender.app', 'Contents', 'Info.plist'), 'blender')
    }
    if (name === 'ditto') {
      await mkdir(join(args[1], 'Contents'), { recursive: true })
      await writeFile(join(args[1], 'Contents', 'Info.plist'), 'blender')
    }
    if (name === 'codesign' && args[0] === '-dv') {
      return {
        stdout: '',
        stderr: `Identifier=org.blenderfoundation.blender\nTeamIdentifier=${team}\n`,
      }
    }
    if (name === 'ps') return { stdout: '/usr/bin/zsh\n', stderr: '' }
    return { stdout: '', stderr: '' }
  }
  return { run, calls }
}

function serve(body: Buffer, respectRange = true) {
  return vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('range')
    const from = range && respectRange ? Number(range.match(/bytes=(\d+)-/)![1]) : 0
    return new Response(new Uint8Array(body.subarray(from)), { status: from > 0 ? 206 : 200 })
  }) as unknown as typeof fetch
}

function installer(run: RunCommand, fetchImpl: typeof fetch, free = 10 * 1024 ** 3) {
  return new UserAppInstaller({
    stateDir,
    applicationsDir: apps,
    runCommand: run,
    fetch: fetchImpl,
    freeBytes: async () => free,
    trash: async (path) => rm(path, { recursive: true, force: true }),
    now: () => new Date('2026-12-06T12:00:00Z'),
    platform: { os: 'darwin', arch: 'arm64' },
  })
}

describe('UserAppInstaller', () => {
  it('downloads, verifies the signature and team, copies into Applications and writes a receipt', async () => {
    const { run, calls } = commands()
    const phases: string[] = []
    const receipt = await installer(run, serve(IMAGE)).install(
      release(),
      new AbortController().signal,
      (progress) => phases.push(progress.phase),
    )
    expect(receipt).toMatchObject({ path: join(apps, 'Blender.app'), version: '5.3.0' })
    expect(await readFile(join(apps, 'Blender.app', 'Contents', 'Info.plist'), 'utf8')).toBe(
      'blender',
    )
    expect(phases).toEqual(expect.arrayContaining(['downloading', 'verifying', 'installing']))
    const tools = calls.map((call) => `${call[0].split('/').pop()} ${call[1]}`)
    expect(tools).toEqual(
      expect.arrayContaining([
        'hdiutil attach',
        'codesign --verify',
        'spctl --assess',
        'ditto ' + calls.find((c) => c[0].endsWith('ditto'))![1],
        'hdiutil detach',
      ]),
    )
    // The verified image is removed once installed; the receipt stays.
    await expect(stat(join(stateDir, 'downloads', 'blender-5.3.0.dmg'))).rejects.toThrow()
    expect(
      JSON.parse(await readFile(join(stateDir, 'receipts', 'blender.json'), 'utf8')).path,
    ).toBe(join(apps, 'Blender.app'))
  })

  it('resumes a partial download with a range request', async () => {
    await mkdir(join(stateDir, 'downloads'), { recursive: true })
    await writeFile(join(stateDir, 'downloads', 'blender-5.3.0.dmg.part'), IMAGE.subarray(0, 10))
    const fetchImpl = serve(IMAGE)
    const received: number[] = []
    await installer(commands().run, fetchImpl).install(
      release(),
      new AbortController().signal,
      (progress) => progress.receivedBytes != null && received.push(progress.receivedBytes),
    )
    // The kept bytes are reported before any new byte arrives, so the bar never jumps back to 0.
    expect(received[0]).toBe(10)
    const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit
    expect(new Headers(init.headers).get('range')).toBe('bytes=10-')
    expect(await stat(join(apps, 'Blender.app'))).toBeTruthy()
  })

  it('starts over when the server ignores the range', async () => {
    await mkdir(join(stateDir, 'downloads'), { recursive: true })
    await writeFile(
      join(stateDir, 'downloads', 'blender-5.3.0.dmg.part'),
      Buffer.from('garbage!!!'),
    )
    await installer(commands().run, serve(IMAGE, false)).install(
      release(),
      new AbortController().signal,
      () => undefined,
    )
    expect(await stat(join(apps, 'Blender.app'))).toBeTruthy()
  })

  it('rejects an image whose SHA-256 differs from the published one', async () => {
    await expect(
      installer(commands().run, serve(IMAGE)).install(
        release({ sha256: '0'.repeat(64) }),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('SHA-256')
    await expect(stat(join(apps, 'Blender.app'))).rejects.toThrow()
  })

  it('rejects an app signed by another publisher and leaves nothing behind', async () => {
    const { run, calls } = commands('SOMEONEELSE')
    await expect(
      installer(run, serve(IMAGE)).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('发布者不符')
    await expect(stat(join(apps, 'Blender.app'))).rejects.toThrow()
    expect(calls.some((call) => call[0].endsWith('hdiutil') && call[1] === 'detach')).toBe(true)
  })

  it('refuses before downloading when the disk is too full or the app already exists', async () => {
    const fetchImpl = serve(IMAGE)
    await expect(
      installer(commands().run, fetchImpl, 10).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('磁盘空间不足')
    await mkdir(join(apps, 'Blender.app'), { recursive: true })
    await expect(
      installer(commands().run, fetchImpl).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('不会覆盖')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('only refuses hosts outside the allow list', async () => {
    await expect(
      installer(commands().run, serve(IMAGE)).install(
        release({ url: 'https://example.com/blender.dmg' }),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toBeInstanceOf(InstallError)
  })

  it('uninstalls only the receipted copy, and not while it runs', async () => {
    const tool = installer(commands().run, serve(IMAGE))
    await expect(tool.uninstall('blender')).rejects.toThrow('没有 Studio 安装的副本')
    await tool.install(release(), new AbortController().signal, () => undefined)

    const running = commands()
    const busy = new UserAppInstaller({
      stateDir,
      applicationsDir: apps,
      runCommand: async (executable, args) =>
        executable.endsWith('/ps')
          ? { stdout: `${join(apps, 'Blender.app')}/Contents/MacOS/Blender\n`, stderr: '' }
          : running.run(executable, args),
      trash: async () => undefined,
    })
    await expect(busy.uninstall('blender')).rejects.toThrow('正在运行')

    await tool.uninstall('blender')
    await expect(stat(join(apps, 'Blender.app'))).rejects.toThrow()
    expect(await tool.readReceipt('blender')).toBeNull()
  })
})
