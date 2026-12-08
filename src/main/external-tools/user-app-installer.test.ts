import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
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
    hosts: ['download.blender.org'],
    sha256: createHash('sha256').update(IMAGE).digest('hex'),
    sizeBytes: IMAGE.length,
    installedBytes: 100,
    layout: { kind: 'dmg-app', source: 'Blender.app' },
    teamId: '68UA947AUU',
    runCheck: { paths: ['Contents/MacOS/Blender'], args: ['--version'] },
    ...overrides,
  }
}

let root: string
let apps: string
let stateDir: string
let studioDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'user-app-installer-'))
  apps = join(root, 'Applications')
  studioDir = join(root, 'userData')
  stateDir = join(studioDir, 'external-tools')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Files the fake disk image or archive "contains", relative to its root. */
const DMG_FILES = ['Blender.app/Contents/Info.plist']

/** hdiutil "mounts" and ditto "extracts" by writing `files`; a plain ditto copies for real. */
function commands(
  team = '68UA947AUU',
  overrides: Record<string, () => never> = {},
  files: string[] = DMG_FILES,
): {
  run: RunCommand
  calls: string[][]
} {
  const calls: string[][] = []
  const unpack = async (into: string) => {
    for (const file of files) {
      // "path -> target" makes a symbolic link, as KiCad's editors are.
      const [path, link] = file.split(' -> ')
      if (link) {
        await mkdir(join(into, path, '..'), { recursive: true })
        await symlink(link, join(into, path))
        continue
      }
      await mkdir(join(into, file, '..'), { recursive: true })
      await writeFile(join(into, file), 'payload')
    }
  }
  const run: RunCommand = async (executable, args) => {
    calls.push([executable, ...args])
    const name = executable.split('/').pop()!
    if (overrides[name]) overrides[name]()
    if (name === 'hdiutil' && args[0] === 'attach')
      await unpack(args[args.indexOf('-mountpoint') + 1])
    if (name === 'ditto' && args[0] === '-x') await unpack(args[3])
    else if (name === 'ditto')
      await cp(args[0], args[1], { recursive: true, verbatimSymlinks: true })
    if (name === 'codesign' && args[0] === '-dv') {
      return {
        stdout: '',
        stderr: `Identifier=org.example\nTeamIdentifier=${team}\n`,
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

function installer(
  run: RunCommand,
  fetchImpl: typeof fetch,
  free = 10 * 1024 ** 3,
  macosMajor = 26,
) {
  return new UserAppInstaller({
    stateDir,
    studioDir,
    applicationsDir: apps,
    runCommand: run,
    fetch: fetchImpl,
    freeBytes: async () => free,
    trash: async (path) => rm(path, { recursive: true, force: true }),
    now: () => new Date('2026-12-06T12:00:00Z'),
    platform: { os: 'darwin', arch: 'arm64', macosMajor },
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
      'payload',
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

  it('refuses before downloading when the disk is too full or a working copy is there', async () => {
    const fetchImpl = serve(IMAGE)
    await expect(
      installer(commands().run, fetchImpl, 10).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('磁盘空间不足')
    // The fake runs any executable successfully, so this copy "runs".
    await mkdir(join(apps, 'Blender.app', 'Contents', 'MacOS'), { recursive: true })
    await writeFile(join(apps, 'Blender.app', 'Contents', 'MacOS', 'Blender'), '')
    await expect(
      installer(commands().run, fetchImpl).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('能运行的副本，Studio 不会覆盖它')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  /** A Blender.app that was only half copied: no main executable, so it can't run. */
  async function halfCopied(): Promise<string> {
    const damaged = join(apps, 'Blender.app')
    await mkdir(join(damaged, 'Contents'), { recursive: true })
    await writeFile(join(damaged, 'Contents', 'broken'), 'x')
    return damaged
  }

  function replacing(
    run: RunCommand,
    trashed: string[],
    fetchImpl: typeof fetch = serve(IMAGE),
  ): UserAppInstaller {
    return new UserAppInstaller({
      stateDir,
      studioDir,
      applicationsDir: apps,
      runCommand: run,
      fetch: fetchImpl,
      freeBytes: async () => 10 * 1024 ** 3,
      trash: async (path) => {
        trashed.push(path)
        await rm(path, { recursive: true, force: true })
      },
      now: () => new Date('2026-12-06T12:00:00Z'),
      platform: { os: 'darwin', arch: 'arm64', macosMajor: 26 },
    })
  }

  it('replaces a copy that cannot run, trashing it only after the new one checks out', async () => {
    const damaged = await halfCopied()
    const { run, calls } = commands()
    const trashed: string[] = []
    await replacing(run, trashed).install(release(), new AbortController().signal, () => undefined)
    expect(trashed).toEqual([damaged])
    expect(existsSync(join(damaged, 'Contents', 'broken'))).toBe(false)
    expect(await readFile(join(damaged, 'Contents', 'Info.plist'), 'utf8')).toBe('payload')
    // The new copy was verified (as the partial) before the old one went to the Trash.
    expect(calls.some((call) => call.at(-1)?.endsWith('.Blender.app.cclink-partial'))).toBe(true)
  })

  it('never trashes a copy that runs or that another publisher signed', async () => {
    const existing = join(apps, 'Blender.app')
    await mkdir(join(existing, 'Contents', 'MacOS'), { recursive: true })
    await writeFile(join(existing, 'Contents', 'mine'), 'x')
    const trashed: string[] = []
    // Runs, even though its files were changed (an add-on written into the bundle).
    await writeFile(join(existing, 'Contents', 'MacOS', 'Blender'), '')
    await expect(
      replacing(commands().run, trashed).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('能运行的副本')
    // Won't run, but another publisher signed it.
    const { run } = commands('OTHERTEAM1')
    const fails: RunCommand = async (executable, args, options) => {
      if (executable.endsWith('/Blender')) throw new Error('dyld: Library not loaded')
      return run(executable, args, options)
    }
    await expect(
      replacing(fails, trashed).install(release(), new AbortController().signal, () => undefined),
    ).rejects.toThrow('其他发布者（OTHERTEAM1）')
    expect(trashed).toEqual([])
    expect(existsSync(join(existing, 'Contents', 'mine'))).toBe(true)
  })

  it('leaves the target alone when it was fixed while downloading', async () => {
    const damaged = await halfCopied()
    const trashed: string[] = []
    const download = serve(IMAGE)
    const fixesDuringDownload = (async (url: URL | RequestInfo, init?: RequestInit) => {
      await mkdir(join(damaged, 'Contents', 'MacOS'), { recursive: true })
      await writeFile(join(damaged, 'Contents', 'MacOS', 'Blender'), '')
      return download(url, init)
    }) as typeof fetch
    await expect(
      replacing(commands().run, trashed, fixesDuringDownload).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('能运行的副本')
    expect(trashed).toEqual([])
    expect(existsSync(join(damaged, 'Contents', 'broken'))).toBe(true)
    expect(existsSync(join(apps, '.Blender.app.cclink-partial'))).toBe(false)
  })

  it('stops without touching the old copy when cancelled while installing', async () => {
    const damaged = await halfCopied()
    const trashed: string[] = []
    const controller = new AbortController()
    const { run } = commands()
    const cancelsAfterCopy: RunCommand = async (executable, args, options) => {
      const result = await run(executable, args, options)
      if (executable.endsWith('ditto') && args[0] !== '-x') controller.abort()
      return result
    }
    await expect(
      replacing(cancelsAfterCopy, trashed).install(release(), controller.signal, () => undefined),
    ).rejects.toThrow()
    expect(trashed).toEqual([])
    expect(existsSync(join(damaged, 'Contents', 'broken'))).toBe(true)
    expect(existsSync(join(apps, '.Blender.app.cclink-partial'))).toBe(false)
  })

  it('never replaces a copy whose check times out, or a self-signed one, or a dangling link', async () => {
    const trashed: string[] = []
    const existing = join(apps, 'Blender.app')
    await mkdir(join(existing, 'Contents', 'MacOS'), { recursive: true })
    await writeFile(join(existing, 'Contents', 'MacOS', 'Blender'), '')
    const { run } = commands()
    // Still starting after 40 s (a first launch being scanned): not known to be damaged.
    const slow: RunCommand = async (executable, args, options) => {
      if (executable.endsWith('/Blender')) {
        throw Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL' })
      }
      return run(executable, args, options)
    }
    const fetchImpl = serve(IMAGE)
    await expect(
      replacing(slow, trashed, fetchImpl).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('超过 40 秒')
    // Won't run and carries an ad-hoc signature: someone built it themselves.
    const adhoc: RunCommand = async (executable, args, options) => {
      if (executable.endsWith('/Blender')) throw new Error('dyld: Library not loaded')
      if (executable.endsWith('codesign') && args[0] === '-dv') {
        return { stdout: '', stderr: 'Signature=adhoc\nTeamIdentifier=not set\n' }
      }
      return run(executable, args, options)
    }
    await expect(
      replacing(adhoc, trashed, fetchImpl).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('本地签名（没有发布者）')
    // A link to a drive that is no longer there: refused before downloading anything.
    await rm(existing, { recursive: true })
    await symlink(join(root, 'unplugged-drive', 'Blender.app'), existing)
    await expect(
      replacing(run, trashed, fetchImpl).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('指向别处的链接')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(trashed).toEqual([])
  })

  it("only replaces a damaged install, never a file or a folder of the user's own", async () => {
    const trashed: string[] = []
    const fetchImpl = serve(IMAGE)
    const { run } = commands()
    // A plain file where Blender.app would go.
    await mkdir(apps, { recursive: true })
    await writeFile(join(apps, 'Blender.app'), 'notes')
    await expect(
      replacing(run, trashed, fetchImpl).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('不是一个文件夹')
    const kicad = release({
      toolId: 'kicad',
      version: '10.0.8',
      layout: { kind: 'dmg-folder', source: 'KiCad', apps: ['KiCad.app'] },
      runCheck: { paths: ['KiCad.app/Contents/MacOS/kicad-cli'], args: ['version'] },
    })
    // The user's own folder called KiCad, with no KiCad.app in it.
    await mkdir(join(apps, 'KiCad', 'projects'), { recursive: true })
    await expect(
      replacing(run, trashed, fetchImpl).install(
        kicad,
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('里没有 KiCad.app')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(trashed).toEqual([])

    // A half-copied KiCad (the app is there but kicad-cli is not) is replaced.
    await rm(join(apps, 'KiCad'), { recursive: true })
    await mkdir(join(apps, 'KiCad', 'KiCad.app', 'Contents'), { recursive: true })
    const files = commands('68UA947AUU', {}, ['KiCad/KiCad.app/Contents/MacOS/kicad-cli'])
    const receipt = await replacing(files.run, trashed).install(
      kicad,
      new AbortController().signal,
      () => undefined,
    )
    expect(receipt.path).toBe(join(apps, 'KiCad'))
    expect(trashed).toEqual([join(apps, 'KiCad')])
  })

  it('reports a self-signed download as 本地签名 rather than a publisher called "not"', async () => {
    const { run } = commands()
    const adhoc: RunCommand = async (executable, args, options) => {
      if (executable.endsWith('codesign') && args[0] === '-dv') {
        return { stdout: '', stderr: 'TeamIdentifier=not set\n' }
      }
      return run(executable, args, options)
    }
    await expect(
      installer(adhoc, serve(IMAGE)).install(
        release(),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('实际 本地签名')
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
      studioDir,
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

  it('copies a whole folder of apps, checks the real apps and keeps links inside', async () => {
    const folder = release({
      toolId: 'kicad',
      version: '10.0.8',
      layout: { kind: 'dmg-folder', source: 'KiCad', apps: ['KiCad.app'] },
    })
    // Real KiCad: the editors beside KiCad.app are links into it.
    const { run, calls } = commands('68UA947AUU', {}, [
      'KiCad/KiCad.app/Contents/MacOS/kicad-cli',
      'KiCad/KiCad.app/Contents/Applications/pcbnew.app/Contents/Info.plist',
      'KiCad/PCB Editor.app -> KiCad.app/Contents/Applications/pcbnew.app',
    ])
    const receipt = await installer(run, serve(IMAGE)).install(
      folder,
      new AbortController().signal,
      () => undefined,
    )
    expect(receipt.path).toBe(join(apps, 'KiCad'))
    expect(await stat(join(apps, 'KiCad', 'PCB Editor.app', 'Contents', 'Info.plist'))).toBeTruthy()
    const assessed = calls
      .filter((c) => c[0].endsWith('spctl'))
      .map((c) => c.at(-1)!.split('/').pop())
    // The copy's real app, before it is renamed into place.
    expect(assessed).toEqual(['KiCad.app'])

    await rm(join(apps, 'KiCad'), { recursive: true })
    const escaping = commands('68UA947AUU', {}, [
      'KiCad/KiCad.app/Contents/MacOS/kicad-cli',
      'KiCad/Helper.app -> /System/Applications/Calculator.app',
    ])
    await expect(
      installer(escaping.run, serve(IMAGE)).install(
        folder,
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('Helper.app 指向目录之外')
    await expect(stat(join(apps, 'KiCad'))).rejects.toThrow()

    const missingApp = commands('68UA947AUU', {}, ['KiCad/README.txt'])
    await expect(
      installer(missingApp.run, serve(IMAGE)).install(
        folder,
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('缺少 KiCad.app')
  })

  it("unpacks command-line tools into Studio's folder and checks their signature", async () => {
    const tools = release({
      toolId: 'adb',
      version: '37.0.3',
      url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-darwin.zip',
      hosts: ['dl.google.com'],
      layout: {
        kind: 'zip',
        source: 'platform-tools',
        target: 'android-sdk/platform-tools',
        binaries: ['adb'],
      },
      teamId: 'EQHXZ8M8AV',
    })
    const { run, calls } = commands('EQHXZ8M8AV', {}, [
      'platform-tools/adb',
      'platform-tools/fastboot',
    ])
    const receipt = await installer(run, serve(IMAGE)).install(
      tools,
      new AbortController().signal,
      () => undefined,
    )
    expect(receipt.path).toBe(join(studioDir, 'android-sdk', 'platform-tools'))
    expect(await stat(join(studioDir, 'android-sdk', 'platform-tools', 'adb'))).toBeTruthy()
    // No disk image, and Gatekeeper does not assess a bare binary.
    expect(calls.some((c) => c[0].endsWith('hdiutil'))).toBe(false)
    expect(calls.some((c) => c[0].endsWith('spctl'))).toBe(false)
    expect(calls).toContainEqual([
      '/usr/bin/codesign',
      '--verify',
      '--strict',
      join(studioDir, 'android-sdk', '.platform-tools.cclink-partial', 'adb'),
    ])

    await rm(join(studioDir, 'android-sdk'), { recursive: true })
    await expect(
      installer(commands('SOMEONEELSE', {}, ['platform-tools/adb']).run, serve(IMAGE)).install(
        tools,
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('发布者不符')
    await expect(stat(join(studioDir, 'android-sdk', 'platform-tools'))).rejects.toThrow()
  })

  it("follows redirects only within the release's hosts", async () => {
    const hops = (location: string) =>
      vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
        expect(init?.redirect).toBe('manual')
        return String(url).startsWith('https://download.blender.org/')
          ? new Response(null, { status: 302, headers: { location } })
          : new Response(new Uint8Array(IMAGE), { status: 200 })
      }) as unknown as typeof fetch
    const mirrored = release({ hosts: ['download.blender.org', 'mirror.blender.org'] })
    await installer(commands().run, hops('https://mirror.blender.org/x.dmg')).install(
      mirrored,
      new AbortController().signal,
      () => undefined,
    )
    expect(await stat(join(apps, 'Blender.app'))).toBeTruthy()

    await rm(join(apps, 'Blender.app'), { recursive: true })
    await expect(
      installer(commands().run, hops('https://evil.example/x.dmg')).install(
        mirrored,
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('evil.example')
  })

  it('refuses a build that needs a newer macOS', async () => {
    const fetchImpl = serve(IMAGE)
    await expect(
      installer(commands().run, fetchImpl, 10 * 1024 ** 3, 14).install(
        release({ minimumMacos: 15 }),
        new AbortController().signal,
        () => undefined,
      ),
    ).rejects.toThrow('macOS 15')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
