import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { homedir, release as osRelease, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { ExternalToolId } from '../../shared/external-tools'

const execFileAsync = promisify(execFile)

/**
 * What the download holds and where it goes:
 * - `dmg-app`: one `.app` in a disk image, copied to `~/Applications/<name>`;
 * - `dmg-folder`: a folder of apps in a disk image (KiCad), copied whole to `~/Applications/<name>`;
 *   `apps` are the real bundles to check; links beside them must point inside the folder;
 * - `zip`: command-line tools; `source` inside the archive is copied to `target` under Studio's
 *   user data directory, and every listed binary must carry the publisher's signature.
 */
export type InstallLayout =
  | { kind: 'dmg-app'; source: string }
  | { kind: 'dmg-folder'; source: string; apps: string[] }
  | { kind: 'zip'; source: string; target: string; binaries: string[] }

/** One pinned official build Studio may install. */
export interface UserAppRelease {
  toolId: ExternalToolId
  version: string
  url: string
  /** Hosts the URL and each redirect may use; anything else is refused. */
  hosts: string[]
  sha256: string
  sizeBytes: number
  /** Roughly the size once installed, for the free-space check. */
  installedBytes: number
  layout: InstallLayout
  /** Apple Developer Team ID everything installed must be signed by. */
  teamId: string
  /** Oldest macOS major version the build runs on. */
  minimumMacos?: number
}

const MAX_REDIRECTS = 5
/** No byte for this long means the download stalled. */
const STALL_TIMEOUT_MS = 60_000

export interface InstallProgress {
  phase: 'downloading' | 'verifying' | 'installing'
  receivedBytes: number
  totalBytes: number
}

export interface InstallReceipt {
  toolId: ExternalToolId
  version: string
  path: string
  sha256: string
  installedAt: string
}

export type RunCommand = (
  executable: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>

export interface UserAppInstallerOptions {
  /** `userData/external-tools`: partial downloads and install receipts. */
  stateDir: string
  /** Studio's `userData`; `zip` layouts install below it. */
  studioDir: string
  applicationsDir?: string
  runCommand?: RunCommand
  fetch?: typeof fetch
  freeBytes?: (path: string) => Promise<number>
  /** Moves a path to the Trash (Electron `shell.trashItem`). */
  trash: (path: string) => Promise<void>
  now?: () => Date
  /** Defaults to this process; tests pass darwin/arm64. */
  platform?: { os: NodeJS.Platform; arch: string; macosMajor?: number }
}

export class InstallError extends Error {}

/**
 * Downloads a pinned official build (resuming a partial file), checks its SHA-256, the Apple
 * signature and Team ID of everything it installs (and the Gatekeeper assessment of apps), then
 * copies it into place beside a temporary name and renames. Never asks for a password, never
 * touches a copy the user installed themselves.
 */
export class UserAppInstaller {
  private readonly applicationsDir: string
  private readonly runCommand: RunCommand
  private readonly fetchImpl: typeof fetch
  private readonly freeBytes: (path: string) => Promise<number>
  private readonly now: () => Date

  constructor(private readonly options: UserAppInstallerOptions) {
    this.applicationsDir = options.applicationsDir ?? join(homedir(), 'Applications')
    this.runCommand =
      options.runCommand ??
      ((executable, args) => execFileAsync(executable, args, { maxBuffer: 4 * 1024 * 1024 }))
    this.fetchImpl = options.fetch ?? fetch
    this.freeBytes =
      options.freeBytes ??
      (async (path) => {
        const info = await statfs(path)
        return info.bavail * info.bsize
      })
    this.now = options.now ?? (() => new Date())
  }

  targetPath(release: UserAppRelease): string {
    return release.layout.kind === 'zip'
      ? join(this.options.studioDir, release.layout.target)
      : join(this.applicationsDir, basename(release.layout.source))
  }

  async readReceipt(toolId: ExternalToolId): Promise<InstallReceipt | null> {
    try {
      const receipt = JSON.parse(await readFile(this.receiptPath(toolId), 'utf8')) as InstallReceipt
      return receipt.toolId === toolId && typeof receipt.path === 'string' ? receipt : null
    } catch {
      return null
    }
  }

  async install(
    release: UserAppRelease,
    signal: AbortSignal,
    onProgress: (progress: InstallProgress) => void,
  ): Promise<InstallReceipt> {
    const platform = this.options.platform ?? {
      os: process.platform,
      arch: process.arch,
      macosMajor: macosMajor(),
    }
    if (platform.os !== 'darwin' || platform.arch !== 'arm64') {
      throw new InstallError('一键安装目前只支持 Apple 芯片的 macOS，请打开官网手动安装')
    }
    if (
      release.minimumMacos &&
      platform.macosMajor !== undefined &&
      platform.macosMajor < release.minimumMacos
    ) {
      throw new InstallError(
        `这个版本需要 macOS ${release.minimumMacos} 或更新，请打开官网下载适合你系统的版本`,
      )
    }
    const target = this.targetPath(release)
    // A copy already there whose signature says files are missing or changed is damaged
    // (half-copied or partly deleted): replace it, moving it to the Trash only once the new copy
    // has been verified. Anything else there (intact, unsigned, another publisher's or an older
    // build) is the user's and is never touched.
    const replaceDamaged = (await exists(target)) && (await this.isDamaged(target, release))
    if ((await exists(target)) && !replaceDamaged) {
      throw new InstallError(`${target.replace(homedir(), '~')} 已存在，Studio 不会覆盖它`)
    }
    if (replaceDamaged && (await this.isRunning(target))) {
      throw new InstallError('要替换的旧副本已损坏但仍在运行，请先退出它再安装')
    }
    const parent = dirname(target)
    await mkdir(parent, { recursive: true })
    await mkdir(this.downloadsDir(), { recursive: true, mode: 0o700 })
    // Download + unpacked copy + the renamed copy's headroom.
    const needed = release.sizeBytes + release.installedBytes * 2
    const free = await this.freeBytes(parent)
    if (free < needed) {
      throw new InstallError(`磁盘空间不足：需要约 ${gb(needed)}，当前可用 ${gb(free)}`)
    }

    const archive = await this.download(release, signal, onProgress)
    onProgress({
      phase: 'verifying',
      receivedBytes: release.sizeBytes,
      totalBytes: release.sizeBytes,
    })
    if ((await sha256(archive)) !== release.sha256) {
      await rm(archive, { force: true })
      throw new InstallError('安装包 SHA-256 与官方公布的不一致，已删除，请重试')
    }
    signal.throwIfAborted()

    const scratch = await mkdtemp(join(tmpdir(), 'cclink-tool-'))
    const unpacked = join(scratch, 'contents')
    await mkdir(unpacked, { mode: 0o700 })
    let mounted = false
    try {
      if (release.layout.kind === 'zip') {
        await this.runCommand('/usr/bin/ditto', ['-x', '-k', archive, unpacked]).catch((error) => {
          throw new InstallError(`无法解压安装包：${message(error)}`)
        })
      } else {
        await this.runCommand('/usr/bin/hdiutil', [
          'attach',
          '-readonly',
          '-nobrowse',
          '-noautoopen',
          '-mountpoint',
          unpacked,
          archive,
        ]).catch((error) => {
          throw new InstallError(`无法挂载安装包：${message(error)}`)
        })
        mounted = true
      }
      const source = join(unpacked, release.layout.source)
      if (!(await exists(source))) {
        throw new InstallError(`安装包里没有 ${release.layout.source}`)
      }

      onProgress({
        phase: 'installing',
        receivedBytes: release.sizeBytes,
        totalBytes: release.sizeBytes,
      })
      signal.throwIfAborted()
      // Copy beside the target, verify that copy, then rename: an interrupted or rejected copy
      // never looks like an install. The pinned SHA-256 already vouches for the image itself, and
      // checking a large app inside a compressed disk image is many times slower than on disk.
      const partial = join(parent, `.${basename(target)}.cclink-partial`)
      await rm(partial, { recursive: true, force: true })
      try {
        await this.runCommand('/usr/bin/ditto', [source, partial])
        await this.verify(partial, release)
        if (replaceDamaged && (await exists(target))) await this.options.trash(target)
        if (await exists(target)) throw new InstallError('安装过程中目标位置出现了另一份')
        await rename(partial, target)
      } catch (error) {
        await rm(partial, { recursive: true, force: true })
        throw error
      }
    } finally {
      if (mounted) {
        await this.runCommand('/usr/bin/hdiutil', ['detach', unpacked]).catch(() =>
          this.runCommand('/usr/bin/hdiutil', ['detach', '-force', unpacked]).catch(
            () => undefined,
          ),
        )
      }
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
    }

    const receipt: InstallReceipt = {
      toolId: release.toolId,
      version: release.version,
      path: target,
      sha256: release.sha256,
      installedAt: this.now().toISOString(),
    }
    await mkdir(this.receiptsDir(), { recursive: true, mode: 0o700 })
    await writeFile(this.receiptPath(release.toolId), JSON.stringify(receipt, null, 2), {
      mode: 0o600,
    })
    await rm(archive, { force: true })
    return receipt
  }

  /** Trashes only the copy recorded in Studio's receipt, and only while it isn't running. */
  async uninstall(toolId: ExternalToolId): Promise<void> {
    const receipt = await this.readReceipt(toolId)
    if (!receipt) throw new InstallError('没有 Studio 安装的副本；你自己安装的版本请自行卸载')
    if (await exists(receipt.path)) {
      if (await this.isRunning(receipt.path)) {
        throw new InstallError(
          toolId === 'adb'
            ? 'adb 正在运行，请先断开 Android 设备或退出 adb server 再卸载'
            : '应用正在运行，请先退出再卸载',
        )
      }
      await this.options.trash(receipt.path)
    }
    await rm(this.receiptPath(toolId), { force: true })
  }

  private async download(
    release: UserAppRelease,
    signal: AbortSignal,
    onProgress: (progress: InstallProgress) => void,
  ): Promise<string> {
    const url = allowedUrl(release.url, release)
    const extension = release.layout.kind === 'zip' ? 'zip' : 'dmg'
    const image = join(this.downloadsDir(), `${release.toolId}-${release.version}.${extension}`)
    const partial = `${image}.part`
    if ((await size(image)) === release.sizeBytes) return image

    let offset = await size(partial)
    if (offset > release.sizeBytes) {
      await rm(partial, { force: true })
      offset = 0
    }
    onProgress({ phase: 'downloading', receivedBytes: offset, totalBytes: release.sizeBytes })
    if (offset < release.sizeBytes) {
      const stall = new AbortController()
      let timer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS)
      const response = await this.fetchFollowing(url, release, {
        signal: AbortSignal.any([signal, stall.signal]),
        headers: {
          'user-agent': 'CCLink-Studio-Tool-Installer/1',
          ...(offset > 0 ? { range: `bytes=${offset}-` } : {}),
        },
      }).catch((error) => {
        clearTimeout(timer)
        if (signal.aborted || error instanceof InstallError) throw error
        throw new InstallError(`下载失败：${message(error)}`)
      })
      // A server that ignores the range sends the whole file again: start over.
      if (offset > 0 && response.status === 200) offset = 0
      if (!response.ok || !response.body || (offset > 0 && response.status !== 206)) {
        clearTimeout(timer)
        throw new InstallError(`下载失败：HTTP ${response.status}`)
      }
      let received = offset
      const tracker = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          clearTimeout(timer)
          timer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS)
          received += chunk.length
          if (received > release.sizeBytes) {
            callback(new InstallError('下载内容超过官方安装包大小'))
            return
          }
          onProgress({
            phase: 'downloading',
            receivedBytes: received,
            totalBytes: release.sizeBytes,
          })
          callback(null, chunk)
        },
      })
      try {
        await pipeline(
          Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
          tracker,
          createWriteStream(partial, { flags: offset > 0 ? 'a' : 'w', mode: 0o600 }),
        )
      } catch (error) {
        // The partial file stays, so the next attempt resumes instead of starting over.
        if (signal.aborted) throw error
        if (error instanceof InstallError) {
          await rm(partial, { force: true })
          throw error
        }
        throw new InstallError(
          stall.signal.aborted
            ? '下载超过 60 秒没有进展，已暂停；再次点击安装会接着下载'
            : `下载中断：${message(error)}，再次点击安装会接着下载`,
        )
      } finally {
        clearTimeout(timer)
      }
    }
    if ((await size(partial)) !== release.sizeBytes) {
      throw new InstallError('下载的文件大小不对，再次点击安装会接着下载')
    }
    await rename(partial, image)
    return image
  }

  /** Follows redirects by hand so every hop stays on the release's own hosts. */
  private async fetchFollowing(
    url: URL,
    release: UserAppRelease,
    init: { signal: AbortSignal; headers: Record<string, string> },
  ): Promise<Response> {
    let current = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await this.fetchImpl(current, { ...init, redirect: 'manual' })
      const location = response.headers.get('location')
      if (response.status < 300 || response.status >= 400 || !location) return response
      await response.body?.cancel().catch(() => undefined)
      current = allowedUrl(new URL(location, current).toString(), release)
    }
    throw new InstallError('下载跳转次数过多')
  }

  /**
   * True only when codesign itself reports a signed copy whose sealed files are missing or were
   * changed. Studio's own command-line tool folder (`zip` layouts) is damaged whenever its tools
   * fail their check, since nothing else lives there.
   */
  private async isDamaged(installed: string, release: UserAppRelease): Promise<boolean> {
    const { layout } = release
    if (layout.kind === 'zip') {
      try {
        await this.verify(installed, release)
        return false
      } catch {
        return true
      }
    }
    const apps =
      layout.kind === 'dmg-app' ? [installed] : layout.apps.map((app) => join(installed, app))
    for (const app of apps) {
      if (!(await exists(app))) continue
      try {
        await this.runCommand('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
      } catch (error) {
        const stderr = (error as { stderr?: unknown }).stderr
        if (
          DAMAGED_SIGNATURE.test(`${message(error)}\n${typeof stderr === 'string' ? stderr : ''}`)
        ) {
          return true
        }
      }
    }
    return false
  }

  private async verify(installed: string, release: UserAppRelease): Promise<void> {
    const { layout } = release
    if (layout.kind === 'dmg-app') return this.verifyApp(installed, release.teamId)
    if (layout.kind === 'dmg-folder') {
      for (const app of layout.apps) await this.verifyApp(join(installed, app), release.teamId)
      // Shortcuts beside the apps (KiCad's editors link into KiCad.app) must stay inside the
      // folder, so everything they open was covered by the checks above.
      const root = await realpath(installed)
      for (const entry of await readdir(installed)) {
        const path = join(installed, entry)
        if (!(await lstat(path)).isSymbolicLink()) continue
        const target = await realpath(path).catch(() => null)
        if (!target?.startsWith(`${root}/`)) {
          throw new InstallError(`安装包里的 ${entry} 指向目录之外，已拒绝`)
        }
      }
      return
    }
    for (const binary of layout.binaries) {
      await this.verifyBinary(join(installed, binary), release.teamId)
    }
  }

  private async verifyApp(app: string, teamId: string): Promise<void> {
    if (!(await exists(app))) throw new InstallError(`安装包里缺少 ${basename(app)}`)
    try {
      await this.runCommand('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    } catch (error) {
      throw new InstallError(`${basename(app)} 签名检查未通过：${message(error)}`)
    }
    await this.checkTeam(app, teamId)
    try {
      await this.runCommand('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])
    } catch (error) {
      throw new InstallError(`${basename(app)} 未通过 macOS 公证检查：${message(error)}`)
    }
  }

  /**
   * Command-line tools: Developer ID signature and Team ID. Gatekeeper does not assess a bare
   * binary that was not downloaded by a browser (no quarantine), so the pinned SHA-256 and the
   * signature are what vouch for it.
   */
  private async verifyBinary(binary: string, teamId: string): Promise<void> {
    if (!(await exists(binary))) throw new InstallError(`安装包里缺少 ${basename(binary)}`)
    try {
      await this.runCommand('/usr/bin/codesign', ['--verify', '--strict', binary])
    } catch (error) {
      throw new InstallError(`${basename(binary)} 签名检查未通过：${message(error)}`)
    }
    await this.checkTeam(binary, teamId)
  }

  private async checkTeam(path: string, teamId: string): Promise<void> {
    const { stdout, stderr } = await this.runCommand('/usr/bin/codesign', [
      '-dv',
      '--verbose=2',
      path,
    ])
    const team = `${stdout}\n${stderr}`.match(/^TeamIdentifier=(\S+)/m)?.[1]
    if (team !== teamId) {
      throw new InstallError(
        `${basename(path)} 发布者不符：期望 ${teamId}，实际 ${team ?? '未签名'}`,
      )
    }
  }

  private async isRunning(appPath: string): Promise<boolean> {
    try {
      const { stdout } = await this.runCommand('/bin/ps', ['-axo', 'comm='])
      return stdout.split('\n').some((line) => line.startsWith(`${appPath}/`))
    } catch {
      return false
    }
  }

  private downloadsDir(): string {
    return join(this.options.stateDir, 'downloads')
  }

  private receiptsDir(): string {
    return join(this.options.stateDir, 'receipts')
  }

  private receiptPath(toolId: ExternalToolId): string {
    return join(this.receiptsDir(), `${toolId}.json`)
  }
}

/** codesign's wording for a signed bundle whose files were removed, added or changed. */
const DAMAGED_SIGNATURE =
  /sealed resource is missing or invalid|file (?:added|modified|missing)|code or signature have been modified|no resources but signature indicates/i

function allowedUrl(value: string, release: UserAppRelease): URL {
  const url = new URL(value)
  if (url.protocol !== 'https:' || !release.hosts.includes(url.hostname)) {
    throw new InstallError(`下载地址不在允许列表：${url.hostname}`)
  }
  return url
}

/** Darwin 20–24 are macOS 11–15; Darwin 25 is macOS 26. */
function macosMajor(): number | undefined {
  if (process.platform !== 'darwin') return undefined
  const darwin = Number(osRelease().split('.')[0])
  return darwin >= 25 ? darwin + 1 : darwin - 9
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function size(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split('\n')[0].slice(0, 200)
}
