import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { ExternalToolId } from '../../shared/external-tools'

const execFileAsync = promisify(execFile)

/** One pinned official build Studio may install into `~/Applications`. */
export interface UserAppRelease {
  toolId: ExternalToolId
  version: string
  url: string
  sha256: string
  sizeBytes: number
  /** Name of the single `.app` inside the disk image, and of the installed copy. */
  appName: string
  /** Apple Developer Team ID the app must be signed by. */
  teamId: string
}

/** Only official hosts; a URL in the catalog outside this list is refused. */
const ALLOWED_HOSTS = new Set(['download.blender.org'])
/** Image + copy + headroom, so a full disk fails before anything is half written. */
const DISK_SPACE_FACTOR = 3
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
  applicationsDir?: string
  runCommand?: RunCommand
  fetch?: typeof fetch
  freeBytes?: (path: string) => Promise<number>
  /** Moves a path to the Trash (Electron `shell.trashItem`). */
  trash: (path: string) => Promise<void>
  now?: () => Date
  /** Defaults to this process; tests pass darwin/arm64. */
  platform?: { os: NodeJS.Platform; arch: string }
}

export class InstallError extends Error {}

/**
 * Downloads a pinned official disk image (resuming a partial file), checks its SHA-256, the app's
 * Apple signature, Team ID and Gatekeeper assessment, then copies the app into `~/Applications`.
 * Never asks for a password, never touches a copy the user installed themselves.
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
    return join(this.applicationsDir, release.appName)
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
    const platform = this.options.platform ?? { os: process.platform, arch: process.arch }
    if (platform.os !== 'darwin' || platform.arch !== 'arm64') {
      throw new InstallError('一键安装目前只支持 Apple 芯片的 macOS，请打开官网手动安装')
    }
    const target = this.targetPath(release)
    if (await exists(target)) {
      throw new InstallError(`${target.replace(homedir(), '~')} 已存在，Studio 不会覆盖它`)
    }
    await mkdir(this.applicationsDir, { recursive: true })
    await mkdir(this.downloadsDir(), { recursive: true, mode: 0o700 })
    const free = await this.freeBytes(this.applicationsDir)
    if (free < release.sizeBytes * DISK_SPACE_FACTOR) {
      throw new InstallError(
        `磁盘空间不足：需要约 ${gb(release.sizeBytes * DISK_SPACE_FACTOR)}，当前可用 ${gb(free)}`,
      )
    }

    const image = await this.download(release, signal, onProgress)
    onProgress({
      phase: 'verifying',
      receivedBytes: release.sizeBytes,
      totalBytes: release.sizeBytes,
    })
    if ((await sha256(image)) !== release.sha256) {
      await rm(image, { force: true })
      throw new InstallError('安装包 SHA-256 与官方公布的不一致，已删除，请重试')
    }
    signal.throwIfAborted()

    const mountRoot = await mkdtemp(join(tmpdir(), 'cclink-tool-dmg-'))
    const mountPoint = join(mountRoot, 'volume')
    await mkdir(mountPoint, { mode: 0o700 })
    let mounted = false
    try {
      await this.runCommand('/usr/bin/hdiutil', [
        'attach',
        '-readonly',
        '-nobrowse',
        '-noautoopen',
        '-mountpoint',
        mountPoint,
        image,
      ]).catch((error) => {
        throw new InstallError(`无法挂载安装包：${message(error)}`)
      })
      mounted = true
      const app = join(mountPoint, release.appName)
      if (!(await exists(app))) throw new InstallError(`安装包里没有 ${release.appName}`)
      await this.verifyApp(app, release)

      onProgress({
        phase: 'installing',
        receivedBytes: release.sizeBytes,
        totalBytes: release.sizeBytes,
      })
      signal.throwIfAborted()
      // Copy beside the target, then rename: an interrupted copy never looks like an install.
      const partial = join(this.applicationsDir, `.${release.appName}.cclink-partial`)
      await rm(partial, { recursive: true, force: true })
      try {
        await this.runCommand('/usr/bin/ditto', [app, partial])
        await this.verifyApp(partial, release)
        if (await exists(target)) throw new InstallError('安装过程中目标位置出现了另一份应用')
        await rename(partial, target)
      } catch (error) {
        await rm(partial, { recursive: true, force: true })
        throw error
      }
    } finally {
      if (mounted) {
        await this.runCommand('/usr/bin/hdiutil', ['detach', mountPoint]).catch(() =>
          this.runCommand('/usr/bin/hdiutil', ['detach', '-force', mountPoint]).catch(
            () => undefined,
          ),
        )
      }
      await rm(mountRoot, { recursive: true, force: true }).catch(() => undefined)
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
    await rm(image, { force: true })
    return receipt
  }

  /** Trashes only the copy recorded in Studio's receipt, and only while it isn't running. */
  async uninstall(toolId: ExternalToolId): Promise<void> {
    const receipt = await this.readReceipt(toolId)
    if (!receipt) throw new InstallError('没有 Studio 安装的副本；你自己安装的版本请自行卸载')
    if (await exists(receipt.path)) {
      if (await this.isRunning(receipt.path)) {
        throw new InstallError('应用正在运行，请先退出再卸载')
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
    const url = new URL(release.url)
    if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) {
      throw new InstallError('下载地址不在允许列表')
    }
    const image = join(this.downloadsDir(), `${release.toolId}-${release.version}.dmg`)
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
      const response = await this.fetchImpl(url, {
        redirect: 'error',
        signal: AbortSignal.any([signal, stall.signal]),
        headers: {
          'user-agent': 'CCLink-Studio-Tool-Installer/1',
          ...(offset > 0 ? { range: `bytes=${offset}-` } : {}),
        },
      }).catch((error) => {
        clearTimeout(timer)
        throw signal.aborted ? error : new InstallError(`下载失败：${message(error)}`)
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

  private async verifyApp(app: string, release: UserAppRelease): Promise<void> {
    try {
      await this.runCommand('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    } catch (error) {
      throw new InstallError(`应用签名检查未通过：${message(error)}`)
    }
    const { stdout, stderr } = await this.runCommand('/usr/bin/codesign', [
      '-dv',
      '--verbose=2',
      app,
    ])
    const team = `${stdout}\n${stderr}`.match(/^TeamIdentifier=(\S+)/m)?.[1]
    if (team !== release.teamId) {
      throw new InstallError(`应用发布者不符：期望 ${release.teamId}，实际 ${team ?? '未签名'}`)
    }
    try {
      await this.runCommand('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])
    } catch (error) {
      throw new InstallError(`未通过 macOS 公证检查：${message(error)}`)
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
