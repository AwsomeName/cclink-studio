import { createReadStream, createWriteStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import { downloadPackage } from '../runtime-components/runtime-package-download'

const PACKAGE_NAME = 'chatcc-agent'
const REGISTRY = 'https://registry.npmjs.org'
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const MODULE_PATH =
  /^node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*)*$/
const METADATA_TIMEOUT_MS = 20_000
const MAX_DEPENDENCIES = 200
const MAX_FILES = 20_000
const MAX_EXPANDED_BYTES = 300 * 1024 * 1024

export interface AgentRelease {
  version: string
  tarball: string
  integrity: string
}

interface LockEntry {
  version?: string
  resolved?: string
  integrity?: string
  dev?: boolean
  optional?: boolean
  devOptional?: boolean
}

export interface AgentPackageStoreDependencies {
  fetchJson?: (url: string) => Promise<unknown>
  download?: typeof downloadPackage
}

/**
 * Owns the downloaded copies of the one npm package Studio may run (ADR 0059).
 * Each version sits in an npm-prefix layout, `<version>/lib/node_modules/chatcc-agent`,
 * because the Agent locates its optional terminal module relative to that.
 */
export class AgentPackageStore {
  private readonly fetchJson: (url: string) => Promise<unknown>
  private readonly download: typeof downloadPackage

  constructor(
    private readonly root: string,
    dependencies: AgentPackageStoreDependencies = {},
  ) {
    this.fetchJson = dependencies.fetchJson ?? fetchJson
    this.download = dependencies.download ?? downloadPackage
  }

  modulesRoot(version: string): string {
    if (!VERSION.test(version)) throw new Error('Agent 版本号无效')
    return join(this.root, version, 'lib', 'node_modules')
  }

  packageRoot(version: string): string {
    return join(this.modulesRoot(version), PACKAGE_NAME)
  }

  async latest(): Promise<AgentRelease> {
    const data = (await this.fetchJson(`${REGISTRY}/${PACKAGE_NAME}/latest`)) as {
      name?: unknown
      version?: unknown
      dist?: { tarball?: unknown; integrity?: unknown }
    } | null
    const version = data?.version
    const tarball = data?.dist?.tarball
    const integrity = data?.dist?.integrity
    if (
      data?.name !== PACKAGE_NAME ||
      typeof version !== 'string' ||
      !VERSION.test(version) ||
      typeof tarball !== 'string' ||
      typeof integrity !== 'string'
    )
      throw new Error('npm 返回的 Agent 版本信息无效')
    return { version, tarball, integrity }
  }

  async isInstalled(version: string): Promise<boolean> {
    return (await this.readVersion(this.packageRoot(version))) === version
  }

  /** Installs into a staging folder and renames it, so a half-finished download is never used. */
  async install(release: AgentRelease, onProgress: (text: string) => void): Promise<void> {
    if (await this.isInstalled(release.version)) return
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const staging = await mkdtemp(join(this.root, '.staging-'))
    const budget = { files: 0, bytes: 0 }
    try {
      const packageRoot = join(staging, 'lib', 'node_modules', PACKAGE_NAME)
      onProgress(`正在下载 Agent ${release.version}`)
      await this.unpack(staging, release.tarball, release.integrity, packageRoot, budget)
      if ((await this.readVersion(packageRoot)) !== release.version)
        throw new Error('Agent 安装包的名称或版本与 npm 不一致')
      const dependencies = await readLockedDependencies(packageRoot)
      for (const [index, [path, entry]] of dependencies.entries()) {
        onProgress(`正在下载依赖 ${index + 1}/${dependencies.length}`)
        await this.unpack(
          staging,
          entry.resolved!,
          entry.integrity!,
          join(packageRoot, path),
          budget,
        )
      }
      const target = join(this.root, release.version)
      await rm(target, { recursive: true, force: true })
      await rename(staging, target)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }

  /** Removes every version, and every abandoned staging folder, that is not listed. */
  async prune(keep: ReadonlySet<string>): Promise<void> {
    for (const name of await readdir(this.root).catch(() => []))
      if (!keep.has(name)) await rm(join(this.root, name), { recursive: true, force: true })
  }

  private async unpack(
    staging: string,
    url: string,
    integrity: string,
    target: string,
    budget: { files: number; bytes: number },
  ): Promise<void> {
    const archive = join(staging, 'package.tgz')
    await this.download(url, archive, integrity, () => undefined)
    await extractNpmArchive(archive, target, budget)
    await rm(archive, { force: true })
  }

  private async readVersion(packageRoot: string): Promise<string | null> {
    try {
      const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
      return manifest.name === PACKAGE_NAME ? String(manifest.version) : null
    } catch {
      return null
    }
  }
}

/** The published shrinkwrap pins every runtime dependency by URL and SHA-512, so npm is not needed. */
async function readLockedDependencies(packageRoot: string): Promise<Array<[string, LockEntry]>> {
  const lock = JSON.parse(await readFile(join(packageRoot, 'npm-shrinkwrap.json'), 'utf8')) as {
    packages?: Record<string, LockEntry>
  }
  const required = Object.entries(lock.packages ?? {}).filter(
    ([path, entry]) => path && !entry.dev && !entry.optional && !entry.devOptional,
  )
  if (required.length === 0 || required.length > MAX_DEPENDENCIES)
    throw new Error('Agent 安装包没有可用的依赖清单')
  for (const [path, entry] of required)
    if (!MODULE_PATH.test(path) || !entry.resolved || !entry.integrity?.startsWith('sha512-'))
      throw new Error(`Agent 依赖清单中有无法校验的条目：${path.slice(0, 80)}`)
  return required.sort(([left], [right]) => left.localeCompare(right))
}

export async function extractNpmArchive(
  archivePath: string,
  target: string,
  budget: { files: number; bytes: number } = { files: 0, bytes: 0 },
): Promise<void> {
  const archive = extract()
  archive.on('entry', (header, stream, next) => {
    void (async () => {
      if (header.type !== 'directory') {
        // npm strips the first path segment whatever its name is.
        const path = header.name.split('/').slice(1).join('/')
        const destination = join(target, path)
        const inside = relative(target, destination)
        budget.files += 1
        budget.bytes += header.size ?? 0
        if (
          header.type !== 'file' ||
          !inside ||
          inside === '..' ||
          inside.startsWith(`..${sep}`) ||
          header.name.includes('\0') ||
          budget.files > MAX_FILES ||
          budget.bytes > MAX_EXPANDED_BYTES
        )
          throw new Error('安装包包含不允许的内容')
        await mkdir(dirname(destination), { recursive: true })
        const mode = (header.mode ?? 0) & 0o111 ? 0o755 : 0o644
        await pipeline(stream, createWriteStream(destination, { flags: 'wx', mode }))
      } else {
        stream.resume()
      }
      next()
    })().catch((error) =>
      archive.destroy(error instanceof Error ? error : new Error(String(error))),
    )
  })
  await pipeline(createReadStream(archivePath), createGunzip(), archive)
}

export interface AgentHostComponents {
  /** Studio's own node-pty, already built for this Electron. */
  nodePtyRoot: string
  claudeAgentSdkRoot: string
  fileHelper: string
}

/**
 * Puts Studio's signed native parts where the unmodified package looks for them. Copied on every
 * start, because a Studio update may bring a build for another Electron. A missing part only
 * disables the feature that needs it.
 */
export async function placeHostComponents(
  store: AgentPackageStore,
  version: string,
  components: AgentHostComponents,
): Promise<string[]> {
  const modules = store.modulesRoot(version)
  const agent = store.packageRoot(version)
  const sdk = join(agent, 'node_modules', '@anthropic-ai', 'claude-agent-sdk')
  const parts: Array<[string, Array<[string, string]>]> = [
    [
      '终端',
      // Not `prebuilds`: the Agent would test its non-executable helper and report no terminal.
      ['package.json', 'lib', 'build/Release/pty.node', 'build/Release/spawn-helper'].map(
        (path) => [join(components.nodePtyRoot, path), join(modules, 'node-pty', path)],
      ),
    ],
    [
      'Claude',
      ['package.json', 'sdk.mjs', 'LICENSE.md'].map((path) => [
        join(components.claudeAgentSdkRoot, path),
        join(sdk, path),
      ]),
    ],
    [
      '新建和重命名文件',
      [[components.fileHelper, join(agent, 'src', 'native', 'bin', 'chatcc-file-atomic')]],
    ],
  ]
  const missing: string[] = []
  for (const [label, files] of parts) {
    try {
      for (const [from, to] of files) {
        await rm(to, { recursive: true, force: true })
        await mkdir(dirname(to), { recursive: true })
        await cp(from, to, { recursive: true })
      }
    } catch (error) {
      console.warn(`[CCLink Agent] 组件不可用 ${label}:`, error)
      missing.push(label)
    }
  }
  return missing
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    headers: { 'user-agent': 'CCLink-Studio-Runtime-Installer/1' },
  })
  if (!response.ok) throw new Error(`无法连接 npm：HTTP ${response.status}`)
  return response.json()
}
