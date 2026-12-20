import { setTimeout as delay } from 'node:timers/promises'
import { qualityResponse, type QualityRun } from './quality-report'
import { app, type WebContents } from 'electron'
import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { lstat, mkdir, realpath, writeFile, rename } from 'node:fs/promises'
import { z } from 'zod'
import { managedProfile } from './managed-profile'
import { repository, installPackage, verifyFiles } from './service-package'
import { projectOrigin } from './project-app'
import { ProjectProblem, safeRead, digest, missing } from './personal-project'
import type { CustomHost } from './custom-project'

const key = createPublicKey({
  type: 'spki',
  format: 'der',
  key: Buffer.from('MCowBQYDK2VwAyEAdYkB1/d6nNUz5c7IrknRyqy8iYdo0klP93ZVUPokTDY=', 'base64'),
})
const qualityKey = createPublicKey({
  type: 'spki',
  format: 'der',
  key: Buffer.from('MCowBQYDK2VwAyEA5uY2pv9idwChzcXVlnL+v8hO5BzB03hdUjNg2YEeYSk=', 'base64'),
})
const hex = z.string().regex(/^[a-f0-9]{64}$/)
const legacy = z
  .object({
    schema: z.literal(2),
    id: z.literal('managed-local'),
    name: z.string().trim().min(1).max(32),
    publisher: z.string().regex(/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i),
    release: z.literal('managed-local-v1.0.0'),
    operations: z.tuple([z.literal('tests.summary')]),
  })
  .strict()
const quality = legacy.extend({
  schema: z.literal(3),
  release: z.literal('managed-local-v1.1.0'),
  operations: z.tuple([z.literal('tests.summary'), z.literal('tests.quality')]),
})
const declaration = z.discriminatedUnion('schema', [legacy, quality])
const file = <T extends string>(name: T, max: number) =>
  z
    .object({
      name: z.literal(name),
      size: z
        .number()
        .int()
        .positive()
        .max(max * 1048576),
      sha256: hex,
    })
    .strict()
const manifest = z
  .object({
    declaration,
    repositoryId: z.number().int().positive().safe(),
    platform: z.literal('darwin-arm64'),
    node: z.literal('22.22.2'),
    database: z.literal(1),
    source: z.string().regex(/^[a-f0-9]{40}$/),
    expires: z.number().int().safe(),
    bytes: z.number().positive().int().max(67108864),
    sha256: hex,
    files: z.tuple([
      file('node', 140),
      file('LICENSE', 1),
      file('site.mjs', 5),
      file('site.json', 16),
    ]),
  })
  .strict()
const bad = () => new ProjectProblem('管理端来源、签名或版本不符，请检查 Git 地址和签名文件')
const gone = () => new ProjectProblem('管理端已停止或连接失效，请重新启动')
export const randomSecret = () => randomBytes(32).toString('hex')
export function verifySite(config: string, lock: string, origin: string) {
  const env = z
    .object({ manifest: z.string().max(8192), signature: z.string().length(88) })
    .strict()
    .parse(JSON.parse(lock))
  const configValue = declaration.parse(JSON.parse(config))
  if (
    !verify(
      null,
      Buffer.from(env.manifest),
      configValue.schema === 3 ? qualityKey : key,
      Buffer.from(env.signature, 'base64'),
    )
  )
    throw bad()
  const signed = manifest.parse(JSON.parse(env.manifest))
  if (
    signed.expires <= Date.now() ||
    JSON.stringify(configValue) !== JSON.stringify(signed.declaration) ||
    repository(origin) !== signed.declaration.publisher.toLowerCase()
  )
    throw bad()
  return { signed, revision: digest(env.manifest) }
}
export async function inspectSite(root: string, id: string) {
  const profile = await realpath(app.getPath('userData'))
  const homeFor = (repo: number, modern: boolean) =>
    join(
      profile,
      (modern ? 'managed-quality-' : 'managed-') + digest(id + '\0' + root + '\0' + repo),
    )
  const next = await safeRead(join(root, 'studio.apps.v3.json'), 4096)
  if (
    next === null &&
    (await lstat(join(root, 'studio.apps.v3.lock.json')).catch((e) => {
      if (!missing(e)) throw e
    }))
  )
    throw bad()
  const config = next ?? (await safeRead(join(root, 'studio.apps.json'), 4096))
  if (config === null) return
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new ProjectProblem('托管管理端需要 Apple 芯片的 Mac')
  const lock = await safeRead(
    join(root, next ? 'studio.apps.v3.lock.json' : 'studio.apps.lock.json'),
    16384,
  )
  if (!lock) throw bad()
  const origin = await projectOrigin(root)
  let { signed, revision } = verifySite(config, lock, origin)
  if ((next !== null) !== (signed.declaration.schema === 3)) throw bad()
  const previous = homeFor(signed.repositoryId, false)
  // Never upgrade a previously initialized database by opening it with a new binary.
  if (
    next &&
    (await lstat(previous).catch((e) => {
      if (!missing(e)) throw e
    }))
  ) {
    const old = verifySite(
      (await safeRead(join(root, 'studio.apps.json'), 4096)) ?? '',
      (await safeRead(join(root, 'studio.apps.lock.json'), 16384)) ?? '',
      origin,
    )
    if (old.signed.repositoryId !== signed.repositoryId || old.signed.declaration.schema !== 2)
      throw bad()
    signed = old.signed
    revision = old.revision
  }
  const home = homeFor(signed.repositoryId, signed.declaration.schema === 3)
  const cache = join(profile, 'managed-site-packages')
  const folder = join(cache, signed.sha256)
  const cached = await lstat(folder).then(
    (s) => s.isDirectory(),
    () => false,
  )
  return { signed, revision, home, cache, folder, cached, root, id }
}
type Site = NonNullable<Awaited<ReturnType<typeof inspectSite>>>
const owners = new Set<string>()
const exec = promisify(execFile)
async function store(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const s = await lstat(dir)
  if (
    !s.isDirectory() ||
    s.uid !== process.getuid?.() ||
    s.mode & 0o077 ||
    (await realpath(dir)) !== dir
  )
    throw bad()
}
const count = z.number().int().nonnegative().max(10000000)
const summary = z.object({ pending: count, passed: count, failed: count }).strict()
const ok = z.object({ ok: z.literal(true) }).strict()
export class ManagedSite {
  private child?: ChildProcessWithoutNullStreams
  private queue = Promise.resolve()
  private pending?: { id: number; finish: (v: unknown) => void; fail: () => void }
  private seq = 0
  private exited?: Promise<void>
  private stopped?: Promise<void>
  private controller = new AbortController()
  private connections = new AbortController()
  private timer?: NodeJS.Timeout
  private audit?: NodeJS.Timeout
  private nonce = randomSecret()
  private port = 0
  private valid = () =>
    !this.controller.signal.aborted && this.current() && this.site.signed.expires > Date.now()
  get ready() {
    return this.valid() && !!this.port
  }
  constructor(
    readonly site: Site,
    private host: CustomHost,
    private current: () => boolean,
    private ended: (closing?: Promise<void>) => void,
    private verifyIdentity: () => Promise<string>,
  ) {}
  async check() {
    try {
      if (
        !this.valid() ||
        (await this.verifyIdentity()) !== this.site.id ||
        (await inspectSite(this.site.root, this.site.id))?.revision !== this.site.revision ||
        !this.valid()
      )
        throw gone()
    } catch {
      // A missing or untrusted declaration can also remove the Stop button.
      // Do not leave an unreachable process holding the project database.
      void this.stop()
      throw gone()
    }
  }
  private scheduleAudit() {
    if (!this.ready) return
    this.audit = setTimeout(() => {
      void this.check().then(
        () => this.scheduleAudit(),
        () => {},
      )
    }, 2500)
  }
  async start() {
    const { cache, folder, home, root, signed, cached } = this.site
    if (owners.has(home)) {
      this.ended()
      throw new ProjectProblem('管理端已在另一窗口运行或正在退出')
    }
    owners.add(home)
    this.timer = setInterval(() => {
      if (!this.valid()) void this.stop()
    }, 350)
    try {
      await store(cache)
      const signal = this.controller.signal
      if (!cached) {
        const git = this.host.gitWorkspaceService
        if (!git) throw gone()
        const { publisher, release } = signed.declaration
        const bytes = await git
          .downloadProjectAsset(
            root,
            {
              publisher,
              release,
              repositoryId: signed.repositoryId,
              bytes: signed.bytes,
              name: 'managed-local-darwin-arm64.gz',
            },
            signal,
          )
          .catch(() => {
            throw new ProjectProblem('运行包下载失败，请检查 GitHub 账号与版本附件读取权限')
          })
        await installPackage(bytes, signed, cache, signal)
      }
      try {
        await verifyFiles(folder, signed.files)
      } catch {
        await rename(folder, join(cache, '.rejected-' + randomSecret())).catch(() => {})
        throw bad()
      }
      const binary = join(folder, 'node')
      await exec(
        '/usr/bin/codesign',
        [
          '--verify',
          '--strict',
          '--check-notarization',
          '-R=notarized and anchor apple generic and certificate leaf[subject.OU] = HX7739G8FX',
          binary,
        ],
        { timeout: 30000 },
      ).catch(() => {
        throw new ProjectProblem('运行时开发者签名或公证未通过，已停止')
      })
      await store(home)
      const directory = join(home, 'data')
      await store(directory)
      const path = join(home, 'key')
      let secret = await safeRead(path, 64)
      if (secret === null) {
        if (
          await lstat(join(directory, 'admin.db')).catch((e) => {
            if (!missing(e)) throw e
          })
        )
          throw bad()
        secret = randomSecret()
        await writeFile(path, secret, { mode: 0o600, flag: 'wx' })
      }
      if ((await lstat(path)).mode & 0o077 || !hex.safeParse(secret).success) throw bad()
      await this.check()
      const child = (this.child = spawn(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          managedProfile(binary, directory, folder),
          binary,
          '--no-addons',
          '--no-global-search-paths',
          '--max-old-space-size=128',
          join(folder, 'site.mjs'),
        ],
        { cwd: folder, env: { HOME: directory }, stdio: 'pipe' },
      ))
      this.exited = once(child, 'close')
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          this.pending?.fail()
          this.child = undefined
          void this.stop()
        })
      child.stderr.resume()
      child.stdin.on('error', () => {
        this.pending?.fail()
        void this.stop()
      })
      let buffer = Buffer.alloc(0)
      child.stdout.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk])
        try {
          if (buffer.length > 8192 || !this.pending) throw gone()
          if (!buffer.includes(10)) return
          if (buffer.indexOf(10) !== buffer.length - 1) throw gone()
          const { id, ...value } = JSON.parse(buffer.toString())
          if (id !== this.pending.id) throw gone()
          buffer = Buffer.alloc(0)
          this.pending.finish(value)
        } catch {
          this.pending?.fail()
          void this.stop()
        }
      })
      const ready = z
        .object({
          ready: z.literal(this.nonce),
          protocol: z.literal('managed-local-v1'),
          version: z.literal(signed.declaration.release.slice('managed-local-v'.length)),
          schemaVersion: z.literal(1),
          port: z.number().int().min(1024).max(65535),
          mode: z.literal('local'),
          mail: z.literal(false),
          cloud: z.literal(false),
          operations:
            signed.declaration.schema === 3 ? quality.shape.operations : legacy.shape.operations,
        })
        .strict()
        .parse(
          await this.call('start', {
            nonce: this.nonce,
            key: secret,
            directory,
            password: randomSecret(),
          }),
        )
      await this.check()
      this.port = ready.port
      this.scheduleAudit()
    } catch (e) {
      await this.stop()
      if (e instanceof ProjectProblem) throw e
      throw new ProjectProblem('管理端启动失败，请检查托管数据库、锁和运行包')
    }
  }
  private adminViews = new Set<WebContents>()
  async checkLeave() {
    if (!this.ready || !this.supportsReport) return
    for (const wc of this.adminViews) {
      if (wc.isDestroyed()) continue
      // The signed original site answers with a boolean only. No form data crosses into Studio.
      const safe = await Promise.race([
        wc.executeJavaScript('window.studioCanLeave?.() === true').catch(() => false),
        delay(1500, false, { ref: false }),
      ])
      if (safe !== true)
        throw new ProjectProblem(
          '管理端有未保存的编辑、正在写入或页面尚未就绪，请返回原版管理端保存或取消编辑后重试。',
        )
    }
  }
  detach() {
    this.adminViews.clear()
    this.connections.abort()
    this.connections = new AbortController()
  }
  connect() {
    const manager = this.host.browserManager
    if (!manager || !this.ready || !this.child?.pid) throw gone()
    const stopped = this.connections.signal
    return manager.localSites.grant({
      root: this.site.root,
      port: this.port,
      pid: this.child.pid,
      instanceNonce: this.nonce,
      onAttach: (wc) => {
        if (!stopped.aborted && this.supportsReport) this.adminViews.add(wc)
        return () => this.adminViews.delete(wc)
      },
      stopped,
      valid: () => !stopped.aborted && this.ready,
      verify: () => this.check(),
    })
  }
  private call(op: string, body: Record<string, string>) {
    const task = this.queue.then(
      () =>
        new Promise<unknown>((resolve, reject) => {
          const child = this.child
          if (!child || !this.valid()) return reject(gone())
          const id = ++this.seq
          const timer = setTimeout(() => {
            this.pending?.fail()
            void this.stop()
          }, 8000)
          const clear = () => {
            clearTimeout(timer)
            this.pending = undefined
          }
          this.pending = {
            id,
            finish: (v) => {
              clear()
              resolve(v)
            },
            fail: () => {
              clear()
              reject(gone())
            },
          }
          child.stdin.write(JSON.stringify({ id, op, ...body }) + '\n')
        }),
    )
    this.queue = task.then(
      () => {},
      () => {},
    )
    return task
  }
  get supportsReport() {
    return this.site.signed.declaration.schema === 3
  }
  readonly generateReport: QualityRun = async (digest, signal, verify) => {
    const binding = randomSecret()
    const check = async () => {
      signal.throwIfAborted()
      if (!this.supportsReport || !this.ready) throw gone()
      await this.check()
      await verify()
      signal.throwIfAborted()
    }
    await check()
    const deadline = Date.now() + 120000
    try {
      ok.parse(await this.call('quality.request', { binding, digest }))
      while (Date.now() < deadline) {
        await check()
        const result = qualityResponse.parse(await this.call('tests.quality', { binding }))
        if ('report' in result) {
          await check()
          return result
        }
        if (result.error !== 'waiting') return { error: result.error }
        await delay(700, undefined, { signal })
      }
      return { error: 'timeout' }
    } finally {
      await this.revoke(binding).catch(() => this.stop())
    }
  }
  async request(binding: string, name: string, hash: string) {
    ok.parse(await this.call('request', { binding, name, digest: hash }))
  }
  async revoke(binding: string) {
    if (this.ready) ok.parse(await this.call('revoke', { binding }))
  }
  // Issuing a ticket invalidates the prior one. A host check must never
  // interleave with a read, even when a tab is hidden or has stopped polling.
  private probes = new Map<string, Promise<void>>()
  private reads = new Map<string, Promise<z.infer<typeof summary> | null>>()
  async probe(binding: string) {
    const read = this.reads.get(binding)
    if (read) {
      await read
      return
    }
    const previous = this.probes.get(binding)
    if (previous) return previous
    const task = this.issue(binding)
      .then(() => {})
      .finally(() => this.probes.delete(binding))
    this.probes.set(binding, task)
    return task
  }
  read(binding: string, check: () => Promise<void>) {
    const previous = this.reads.get(binding)
    if (previous) return previous
    const task = Promise.resolve(this.probes.get(binding))
      .then(() => this.readOnce(binding, check))
      .finally(() => this.reads.delete(binding))
    this.reads.set(binding, task)
    return task
  }
  private async issue(binding: string) {
    const issued = await this.call('issue', { binding })
    const parsed = z.object({ ticket: hex }).strict().safeParse(issued)
    if (!parsed.success)
      throw new ProjectProblem('管理端未批准或授权已撤销，请在「前端授权」中核对申请')
    return parsed.data.ticket
  }
  private async readOnce(binding: string, check: () => Promise<void>) {
    await check()
    const ticket = await this.issue(binding)
    await check()
    const result = await this.call('tests.summary', { binding, ticket })
    await check()
    if (
      z
        .object({ error: z.literal('no_batch') })
        .strict()
        .safeParse(result).success
    )
      return null
    return z.object({ summary }).strict().parse(result).summary
  }
  stop() {
    if (!this.stopped) {
      this.controller.abort()
      this.connections.abort()
      clearInterval(this.timer)
      clearTimeout(this.audit)
      this.port = 0
      this.stopped = this.close()
      this.ended(this.stopped)
    }
    return this.stopped
  }
  private async close() {
    const child = this.child
    if (child) {
      const timer = setTimeout(() => child.kill('SIGKILL'), 4000)
      child.stdin.end()
      await this.exited
      clearTimeout(timer)
    }
    owners.delete(this.site.home)
  }
}
