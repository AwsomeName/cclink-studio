// Only the host supplies a verification key. Git selects a previously signed
// release, never an executable path, key, environment or arbitrary endpoint.
import { createHash, createPublicKey, verify, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { z } from 'zod'
import { digest, ProjectProblem, safeRead } from './personal-project'
import { GitExecutor } from '../git-backup/git-executor'

const key = createPublicKey({
  type: 'spki',
  format: 'der',
  key: Buffer.from('MCowBQYDK2VwAyEAMVn9JtXHnjYDQsugt5v2zByo1JjRn0x2CNx6qiuyYA4=', 'base64'),
})
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const declaration = z
  .object({
    schema: z.literal(1),
    services: z.tuple([
      z
        .object({
          id: z.literal('release-checklist'),
          publisher: z.string().regex(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/),
          release: z.literal('checklist-v1.0.0'),
          protocol: z.literal('stdio-v1'),
          operations: z.tuple([z.literal('checks.list')]),
        })
        .strict(),
    ]),
  })
  .strict()
const file = <T extends string>(name: T, max: number) =>
  z
    .object({ name: z.literal(name), size: z.number().int().positive().max(max), sha256: hash })
    .strict()
const schema = z
  .object({
    schema: z.literal(1),
    declaration,
    repositoryId: z.number().int().positive().safe(),
    platform: z.literal('darwin-arm64'),
    node: z.literal('22.22.2'),
    database: z.literal(1),
    source: hash,
    expires: z.number().int().positive().safe(),
    bytes: z
      .number()
      .int()
      .positive()
      .max(64 * 1024 * 1024),
    sha256: hash,
    files: z.tuple([
      file('node', 140 * 1024 * 1024),
      file('LICENSE', 1024 * 1024),
      file('checklist.cjs', 512 * 1024),
      file('seed.json', 65536),
    ]),
  })
  .strict()
type Signed = z.infer<typeof schema>
export type ServicePhase = 'download' | 'verify' | 'start'
export type AssetRequest = {
  publisher: string
  repositoryId: number
  release: string
  bytes: number
  sha256: string
  progress: (received: number) => void
}
export type ServiceDownload = (request: AssetRequest, signal: AbortSignal) => Promise<Buffer>
const invalid = () => new ProjectProblem('服务包签名、来源或文件不符，已阻止启动')
export function repository(address: string) {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9_-]+\/[a-z0-9_][a-z0-9_.-]*?)(?:\.git)?\/?$/i
    .exec(address)?.[1]
    .toLowerCase()
}
export function parseServiceLock(lock: string, config: string, origin: string) {
  const envelope = z
    .object({ manifest: z.string().max(8192), signature: z.string().length(88) })
    .strict()
    .parse(JSON.parse(lock))
  if (!verify(null, Buffer.from(envelope.manifest), key, Buffer.from(envelope.signature, 'base64')))
    throw invalid()
  const signed = schema.parse(JSON.parse(envelope.manifest))
  const expected = declaration.parse(JSON.parse(config))
  if (
    signed.expires <= Date.now() ||
    JSON.stringify(signed.declaration) !== JSON.stringify(expected) ||
    repository(origin) !== expected.services[0].publisher.toLowerCase()
  )
    throw invalid()
  return { signed, hash: digest(envelope.manifest) }
}
async function originMatches(root: string, origin: string) {
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 3000 })
  const actual = (
    await git.run(root, ['config', '--local', '--get-all', 'remote.origin.url'])
  ).stdout.trim()
  return !!repository(origin) && repository(actual) === repository(origin)
}
async function readLock(root: string, origin: string) {
  const config = await safeRead(join(root, 'studio.space.json'), 4096)
  if (config === null) return
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new ProjectProblem('此后台需要 Apple 芯片的 Mac，仍可只启用页面')
  const lock = await safeRead(join(root, 'studio.space.lock.json'), 16384)
  if (!lock) throw new ProjectProblem('缺少签名锁定文件，仍可只启用页面')
  return parseServiceLock(lock, config, origin)
}
type PackageFiles = Array<{
  name: Signed['files'][number]['name'] | 'site.mjs' | 'site.json'
  size: number
  sha256: string
}>
export async function verifyFiles(folder: string, files: PackageFiles) {
  if ((await realpath(folder)) !== folder || (await readdir(folder)).length !== files.length)
    throw invalid()
  for (const file of files) {
    const path = join(folder, file.name)
    const stat = await lstat(path)
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== file.size ||
      (await realpath(path)) !== path ||
      (stat.mode & 0o222) !== 0 ||
      (file.name === 'node' && !(stat.mode & 0o100))
    )
      throw invalid()
    const h = createHash('sha256')
    for await (const buf of createReadStream(path)) h.update(buf)
    if (h.digest('hex') !== file.sha256) throw invalid()
  }
}
const unpack = promisify(gunzip)
export async function installPackage(
  archive: Buffer,
  signed: { files: PackageFiles; bytes: number; sha256: string },
  base: string,
  signal: AbortSignal,
) {
  if (
    archive.length !== signed.bytes ||
    createHash('sha256').update(archive).digest('hex') !== signed.sha256
  )
    throw invalid()
  const size = signed.files.reduce((sum, f) => sum + f.size, 0)
  const data = await unpack(archive, { maxOutputLength: size })
  if (data.length !== size) throw invalid()
  signal.throwIfAborted()
  const staging = await mkdtemp(join(base, '.install-'))
  try {
    let offset = 0
    for (const file of signed.files) {
      signal.throwIfAborted()
      const path = join(staging, file.name)
      await writeFile(path, data.subarray(offset, offset + file.size), { flag: 'wx', mode: 0o400 })
      if (file.name === 'node') await chmod(path, 0o500)
      offset += file.size
    }
    await verifyFiles(staging, signed.files)
    signal.throwIfAborted()
    const target = join(base, signed.sha256)
    try {
      await rename(staging, target)
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error
      await verifyFiles(target, signed.files)
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
export class ServicePackage {
  private constructor(
    readonly root: string,
    readonly profile: string,
    private origin: string,
    readonly signed: Signed,
    readonly hash: string,
    private download: ServiceDownload,
  ) {}
  static async inspect(root: string, profile: string, origin: string, download: ServiceDownload) {
    const found = await readLock(root, origin)
    if (!found) return
    if (!(await originMatches(root, origin))) throw invalid()
    const pkg = new ServicePackage(
      root,
      await realpath(profile),
      origin,
      found.signed,
      found.hash,
      download,
    )
    pkg.cached = await pkg.hasCache()
    return pkg
  }
  get base() {
    return join(this.profile, 'space-service-packages')
  }
  get folder() {
    return join(this.base, this.signed.sha256)
  }
  received = 0
  cached = false
  private async hasCache() {
    try {
      if ((await realpath(this.folder)) !== this.folder) throw invalid()
      return true
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw e
    }
  }
  async matches(verifySource = true) {
    try {
      return (
        (await readLock(this.root, this.origin))?.hash === this.hash &&
        (!verifySource || (await originMatches(this.root, this.origin)))
      )
    } catch {
      return false
    }
  }
  async prepare(signal: AbortSignal, phase: (p: ServicePhase) => void) {
    await mkdir(this.base, { recursive: true, mode: 0o700 })
    if ((await realpath(this.base)) !== this.base) throw invalid()
    if (!(await this.hasCache())) {
      this.received = 0
      phase('download')
      const { publisher, release } = this.signed.declaration.services[0]
      const { bytes, sha256, repositoryId } = this.signed
      const bytesRead = await this.download(
        {
          publisher,
          release,
          bytes,
          sha256,
          repositoryId,
          progress: (received) => {
            this.received = received
          },
        },
        signal,
      )
      phase('verify')
      await installPackage(bytesRead, this.signed, this.base, signal)
    }
    phase('verify')
    try {
      await verifyFiles(this.folder, this.signed.files)
    } catch {
      // Never execute or recursively remove an unexpected cache entry. Quarantine
      // the damaged package so an explicit retry can fetch clean bytes.
      this.cached = false
      if (await this.hasCache()) {
        await rename(this.folder, join(this.base, '.rejected-' + randomUUID()))
      }
      throw new ProjectProblem('服务包签名、来源或文件不符，已阻止启动。重试将重新下载')
    }
    this.cached = true
    signal.throwIfAborted()
    if (!(await this.matches())) throw invalid()
    phase('start')
  }
}
