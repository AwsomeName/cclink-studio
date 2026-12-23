import {
  bundleParts,
  hostMaintenance,
  hostTarget,
  unpackHost,
  verifyHostTree,
} from './codexhost-bundle'
import { verifyFreeroutingApp } from './freerouting-component'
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
import { COPY_CHECK_TIMEOUT_MS, forgetRunnableCopies } from '../cad/runnable-copy'
import type { ExternalToolId } from '../../shared/external-tools'

const execFileAsync = promisify(execFile)

/**
 * What the download holds and where it goes:
 * - `dmg-app`: one `.app` in a disk image, copied to `~/Applications/<name>`;
 * - `dmg-folder`: a folder of apps in a disk image (KiCad), copied whole to `~/Applications/<name>`;
 *   `apps` are the real bundles to check; links beside them must point inside the folder;
 * - npm-bundle: registry-signed packages plus the pinned Node distribution. Only Node is
 *   authenticated by its Apple Developer ID. The complete tree is checked before promotion.
 * - `zip`: command-line tools; `source` inside the archive is copied to `target` under Studio's
 *   user data directory, and every listed binary must carry the publisher's signature.
 */
export type InstallLayout =
  | { kind: 'dmg-app'; source: string }
  | { kind: 'dmg-folder'; source: string; apps: string[] }
  | { kind: 'npm-bundle'; source: '.'; target: string; binaries: string[] }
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
  /** Required Apple Developer Team ID for app bundles and layout.binaries. */
  teamId: string
  /** Oldest macOS major version the build runs on. */
  minimumMacos?: number
  /**
   * How to tell whether a copy already at the install location still runs: the first of `paths`
   * (relative to that location) that exists is run with `args`.
   */
  runCheck: { paths: string[]; args: string[] }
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
  directoryId?: string
}

export type RunCommand = (
  executable: string,
  args: string[],
  options?: { timeout?: number; signal?: AbortSignal },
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
  beforeReplace?: (toolId: ExternalToolId, target: string) => Promise<void>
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
      ((executable, args, options) =>
        execFileAsync(executable, args, {
          maxBuffer: 4 * 1024 * 1024,
          timeout: options?.timeout,
          killSignal: 'SIGKILL',
          signal: options?.signal,
        }))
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
    return 'target' in release.layout
      ? join(this.options.studioDir, release.layout.target)
      : join(this.applicationsDir, basename(release.layout.source))
  }

  async readReceipt(toolId: ExternalToolId): Promise<InstallReceipt | null> {
    try {
      const receipt = JSON.parse(await readFile(this.receiptPath(toolId), 'utf8')) as InstallReceipt
      if (toolId === 'codexhost') {
        if (receipt.path !== join(this.options.studioDir, hostTarget)) return null
        const directory = await lstat(receipt.path)
        if (
          !directory.isDirectory() ||
          directory.ino.toString() !== receipt.directoryId ||
          (await realpath(receipt.path)) !== receipt.path
        )
          return null
      }
      return receipt.toolId === toolId && typeof receipt.path === 'string' ? receipt : null
    } catch {
      return null
    }
  }

  private async confirmDirectory(receipt: InstallReceipt): Promise<void> {
    const current = await this.readReceipt(receipt.toolId)
    if (
      !current ||
      current.directoryId !== receipt.directoryId ||
      current.version !== receipt.version
    )
      throw new InstallError('安装目录已变化，已停止操作并保留原文件')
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
    // A copy already at the install location is replaced only when it no longer runs and isn't
    // another publisher's (a half-copied or partly deleted install). Anything that runs, or that
    // someone else signed, is the user's and is never touched. Checked again just before the
    // swap, since a download can take minutes.
    const bundle = release.layout.kind === 'npm-bundle'
    const original = bundle ? await this.readReceipt(release.toolId) : null
    const owned = async () => {
      if (!original || original.path !== target)
        throw new InstallError('目标目录未通过安装记录核验，已保留原文件')
      const policy = hostMaintenance(original.version)
      if (policy.installAction === 'blocked') throw new InstallError(policy.detail)
      await this.options.beforeReplace?.(release.toolId, target)
      await this.confirmDirectory(original)
      return true
    }
    const replaceDamaged = (await present(target))
      ? bundle
        ? await owned()
        : await this.assessExisting(target, release, signal)
      : false
    if (replaceDamaged) await this.refuseIfRunning(target)
    const parent = dirname(target)
    await mkdir(parent, { recursive: true })
    await mkdir(this.downloadsDir(), { recursive: true, mode: 0o700 })
    // Download + unpacked copy + the renamed copy's headroom.
    const needed = release.sizeBytes + release.installedBytes * 2
    const free = await this.freeBytes(parent)
    if (free < needed) {
      throw new InstallError(`磁盘空间不足：需要约 ${gb(needed)}，当前可用 ${gb(free)}`)
    }

    const archives: string[] = []
    let received = 0
    for (const part of bundle ? bundleParts : [release]) {
      const item = { ...release, ...part }
      const archive = await this.download(
        item,
        signal,
        (progress) =>
          onProgress({
            ...progress,
            receivedBytes: received + progress.receivedBytes,
            totalBytes: release.sizeBytes,
          }),
        'name' in part ? '-' + part.name : '',
      )
      archives.push(archive)
      received += item.sizeBytes
      if ((await sha256(archive)) !== item.sha256) {
        await rm(archive, { force: true })
        throw new InstallError('安装包 SHA-256 与官方公布的不一致，已删除，请重试')
      }
      signal.throwIfAborted()
    }
    const archive = archives[0]
    onProgress({ phase: 'verifying', receivedBytes: received, totalBytes: release.sizeBytes })
    const scratch = await mkdtemp(join(tmpdir(), 'cclink-tool-'))
    const unpacked = join(scratch, 'contents')
    await mkdir(unpacked, { mode: 0o700 })
    let mounted = false
    const backup = join(parent, '.' + basename(target) + '.previous')
    let backedUp = false
    try {
      if (bundle) {
        await unpackHost(archives, unpacked)
      } else if (release.layout.kind === 'zip') {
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
        signal.throwIfAborted()
        await this.verify(partial, release)
        signal.throwIfAborted()
        let trashedOld = false
        const targetExists = await present(target)
        if (bundle && targetExists) {
          if (!replaceDamaged || (await present(backup)))
            throw new InstallError('安装目录已变化，已保留现有文件，请重新检测')
          await owned()
          signal.throwIfAborted()
          await rename(target, backup)
          backedUp = true
        } else if (targetExists) {
          if (!replaceDamaged || !(await this.assessExisting(target, release, signal))) {
            throw new InstallError('安装过程中目标位置出现了另一份，已停止，没有改动它')
          }
          await this.refuseIfRunning(target)
          signal.throwIfAborted()
          await this.options.trash(target).catch((error) => {
            throw new InstallError(`无法把损坏的旧副本移到废纸篓，没有改动它：${message(error)}`)
          })
          trashedOld = true
          console.info('[ExternalToolInstall]', {
            toolId: release.toolId,
            action: 'trashed-damaged-copy',
            path: target,
          })
        }
        await rename(partial, target).catch(async (error) => {
          if (backedUp) await rename(backup, target)
          throw new InstallError(
            trashedOld
              ? `新副本没能放到位：${message(error)}；损坏的旧副本在废纸篓里，可以放回`
              : `新副本没能放到位：${message(error)}`,
          )
        })
        forgetRunnableCopies()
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
      ...(bundle ? { directoryId: (await lstat(target)).ino.toString() } : {}),
    }
    const record = this.receiptPath(release.toolId)
    try {
      await mkdir(this.receiptsDir(), { recursive: true, mode: 0o700 })
      await writeFile(record + '.tmp', JSON.stringify(receipt, null, 2), { mode: 0o600 })
      await rename(record + '.tmp', record)
    } catch (error) {
      if (bundle) {
        await rm(target, { recursive: true, force: true })
        if (backedUp) await rename(backup, target)
      }
      throw error
    }
    if (backedUp)
      await this.options.trash(backup).catch(() => {
        console.warn('[ExternalToolInstall] 上一版本暂未移入废纸篓', release.toolId)
      })
    await Promise.all(archives.map((file) => rm(file, { force: true })))
    return receipt
  }

  /** Trashes only the copy recorded in Studio's receipt, and only while it isn't running. */
  async uninstall(toolId: ExternalToolId): Promise<void> {
    const receipt = await this.readReceipt(toolId)
    if (!receipt) throw new InstallError('没有 Studio 安装的副本；你自己安装的版本请自行卸载')
    if (await present(receipt.path)) {
      if (toolId === 'codexhost') {
        if (
          !(await lstat(receipt.path)).isDirectory() ||
          (await realpath(receipt.path)) !== receipt.path
        )
          throw new InstallError('安装目录已变化，已停止卸载')
        await this.options.beforeReplace?.(toolId, receipt.path)
      }
      if (await this.isRunning(receipt.path)) {
        throw new InstallError(
          toolId === 'adb'
            ? 'adb 正在运行，请先断开 Android 设备或退出 adb server 再卸载'
            : '应用正在运行，请先退出再卸载',
        )
      }
      if (toolId === 'codexhost') await this.confirmDirectory(receipt)
      await this.options.trash(receipt.path)
    }
    await rm(this.receiptPath(toolId), { force: true })
    forgetRunnableCopies()
  }

  private async download(
    release: UserAppRelease,
    signal: AbortSignal,
    onProgress: (progress: InstallProgress) => void,
    suffix = '',
  ): Promise<string> {
    const url = allowedUrl(release.url, release)
    const extension =
      release.layout.kind === 'npm-bundle' ? 'tgz' : release.layout.kind === 'zip' ? 'zip' : 'dmg'
    const image = join(
      this.downloadsDir(),
      `${release.toolId}-${release.version}${suffix}.${extension}`,
    )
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
   * For a copy already at the install location: true when it is damaged and may be replaced,
   * otherwise throws why it is left alone (it runs, or another publisher signed it).
   */
  private async assessExisting(
    installed: string,
    release: UserAppRelease,
    signal: AbortSignal,
  ): Promise<boolean> {
    const shown = installed.replace(homedir(), '~')
    const entry = await lstat(installed)
    if (entry.isSymbolicLink()) {
      throw new InstallError(`${shown} 是一个指向别处的链接，Studio 不会替换它；请先把它移走`)
    }
    if (!entry.isDirectory()) {
      throw new InstallError(`${shown} 不是一个文件夹，Studio 不会替换它；请先把它移走`)
    }
    const { layout } = release
    // A folder layout (KiCad) only counts as a broken install when the app is in it, even
    // half-copied; a folder of the user's own that happens to share the name is never replaced.
    if (layout.kind === 'dmg-folder') {
      const apps = await Promise.all(layout.apps.map((app) => exists(join(installed, app))))
      if (!apps.some(Boolean)) {
        throw new InstallError(
          `${shown} 里没有 ${layout.apps.join('、')}，不像是装出来的副本，Studio 不会替换它；请先把它移走`,
        )
      }
    }
    const executable = await firstExisting(
      release.runCheck.paths.map((relative) => join(installed, relative)),
    )
    if (executable) {
      try {
        await this.runCommand(executable, release.runCheck.args, {
          timeout: COPY_CHECK_TIMEOUT_MS,
          signal,
        })
        throw new InstallError(`${shown} 已有一份能运行的副本，Studio 不会覆盖它`)
      } catch (error) {
        if (error instanceof InstallError) throw error
        signal.throwIfAborted()
        // A damaged copy fails at once; one still going after 40 s (a first launch being
        // scanned, a busy disk) may be fine, so it is never treated as damaged.
        const failure = error as { killed?: boolean; code?: unknown }
        if (failure.killed || failure.code === 'ETIMEDOUT') {
          throw new InstallError(
            `${shown} 检查超过 40 秒还没结束，无法确认它是否损坏，Studio 不会覆盖它；请稍后重试`,
          )
        }
      }
    }
    const signed =
      'binaries' in layout
        ? layout.binaries.map((binary) => join(installed, binary))
        : layout.kind === 'dmg-app'
          ? [installed]
          : layout.apps.map((app) => join(installed, app))
    for (const path of signed) {
      if (!(await exists(path))) continue
      const team = await this.teamOf(path)
      if (team === LOCALLY_SIGNED) {
        throw new InstallError(`${shown} 是本地签名（没有发布者）的副本，Studio 不会覆盖它`)
      }
      if (team && team !== release.teamId) {
        throw new InstallError(`${shown} 是其他发布者（${team}）的副本，Studio 不会覆盖它`)
      }
    }
    console.info('[ExternalToolInstall]', {
      toolId: release.toolId,
      action: 'damaged-copy-found',
      path: installed,
    })
    return true
  }

  private async refuseIfRunning(installed: string): Promise<void> {
    if (await this.isRunning(installed)) {
      throw new InstallError('要替换的旧副本已损坏但仍在运行，请先退出它再安装')
    }
  }

  /**
   * The signing Team ID; {@link LOCALLY_SIGNED} for an ad-hoc or self-built signature; null when
   * unsigned or unreadable (a half-copied bundle).
   */
  private async teamOf(path: string): Promise<string | null> {
    try {
      const { stdout, stderr } = await this.runCommand('/usr/bin/codesign', [
        '-dv',
        '--verbose=2',
        path,
      ])
      return teamIdentifier(`${stdout}\n${stderr}`)
    } catch {
      return null
    }
  }

  private async verify(installed: string, release: UserAppRelease): Promise<void> {
    const { layout } = release
    if (layout.kind === 'dmg-app') {
      await this.verifyApp(installed, release.teamId)
      if (release.toolId === 'freerouting') await verifyFreeroutingApp(installed)
      return
    }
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
    if (layout.kind === 'npm-bundle') {
      await verifyHostTree(installed)
      await this.runCommand('/usr/bin/codesign', [
        '--verify',
        '--strict',
        '-R=anchor apple generic and certificate leaf[subject.OU] = "' + release.teamId + '"',
        join(installed, 'bin/node'),
      ])
      const payload = join(installed, 'lib/node_modules/@codexhost/cli-darwin-arm64')
      for (const file of [
        'bin/codexhost',
        'libexec/codexhost-shim',
        'libexec/codexhost-updater',
        'libexec/CodexHost.app/Contents/MacOS/CodexHost',
      ]) {
        await this.runCommand('/usr/bin/codesign', ['--verify', '--strict', join(payload, file)])
      }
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
    const team = teamIdentifier(`${stdout}\n${stderr}`)
    if (team !== teamId) {
      const actual = team === LOCALLY_SIGNED ? '本地签名' : (team ?? '未签名')
      throw new InstallError(`${basename(path)} 发布者不符：期望 ${teamId}，实际 ${actual}`)
    }
  }

  private async isRunning(appPath: string): Promise<boolean> {
    const paths = new Set([appPath, await realpath(appPath).catch(() => appPath)])
    try {
      const { stdout } = await this.runCommand('/bin/ps', ['-axo', 'comm='])
      return stdout
        .split('\n')
        .some((line) => [...paths].some((path) => line.startsWith(`${path}/`)))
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

const LOCALLY_SIGNED = 'not set'

/** `TeamIdentifier=…` from `codesign -dv`; "not set" for ad-hoc and self-built signatures. */
function teamIdentifier(output: string): string | null {
  return output.match(/^TeamIdentifier=(.+)$/m)?.[1]?.trim() || null
}

/** Whether anything is at `path`, a dangling link included. */
async function present(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

async function firstExisting(paths: string[]): Promise<string | null> {
  for (const path of paths) if (await exists(path)) return path
  return null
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
