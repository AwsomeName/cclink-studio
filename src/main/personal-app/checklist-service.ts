import { randomBytes } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, readdir, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { digest, ProjectProblem } from './personal-project'
import type { ServicePackage, ServicePhase } from './service-package'
import type { CustomStatus } from '../../shared/ipc/personal-app'
const operation = z.tuple([z.literal('checks.list')])
const owners = new Set<string>()
const result = z
  .object({
    id: z.number().int().positive(),
    items: z
      .array(
        z
          .object({
            id: z.number().int().positive().safe(),
            title: z.string().trim().min(1).max(128),
            modules: z
              .array(z.enum(['agent', 'cloud', 'app']))
              .min(1)
              .max(3),
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
const invalid = () => new ProjectProblem('本地服务包或空间声明校验失败，未执行仓库脚本')
const failed = () => new ProjectProblem('清单服务未就绪或响应异常，请重新启动服务')
type Pending = { resolve: (value: unknown) => void; reject: () => void; timer: NodeJS.Timeout }
export class ChecklistService {
  private child?: ChildProcessWithoutNullStreams
  private waiting?: Pending
  private ready = false
  private seq = 0
  private disposed = false
  private stopped?: Promise<void>
  private lastError?: string
  onDisconnect?: () => void
  private controller?: AbortController
  private phase?: ServicePhase
  constructor(private pkg: ServicePackage) {}
  get hash() {
    return this.pkg.hash
  }
  private get folder() {
    return this.pkg.folder
  }
  status(granted: boolean): NonNullable<CustomStatus['service']> {
    return {
      hash: this.hash,
      publisher: this.pkg.signed.declaration.services[0].publisher,
      size: this.pkg.signed.bytes,
      received: this.pkg.received,
      cached: this.pkg.cached,
      phase: this.phase,
      running: this.ready,
      granted: this.ready && granted,
      error: this.lastError,
    }
  }
  matches(root: string, verifySource = true) {
    return root === this.pkg.root && this.pkg.matches(verifySource)
  }
  cancel() {
    this.controller?.abort()
  }
  private receive(child: ChildProcessWithoutNullStreams, bytes: Buffer) {
    let next: unknown
    try {
      next = JSON.parse(bytes.toString('utf8'))
    } catch {
      this.stop()
      return
    }
    const pending = this.waiting
    if (!pending || this.child !== child) {
      this.stop()
      return
    }
    this.waiting = undefined
    clearTimeout(pending.timer)
    pending.resolve(next)
  }
  private wait() {
    return new Promise<unknown>((resolve, reject) => {
      this.waiting = {
        resolve,
        reject: () => reject(failed()),
        timer: setTimeout(() => this.stop(), 5000),
      }
    })
  }
  async start(id: string) {
    if (this.child || this.disposed) throw failed()
    await this.stopped
    if (owners.has(id)) throw new ProjectProblem('此空间的清单服务已在另一窗口启动')
    owners.add(id)
    const controller = new AbortController()
    this.controller = controller
    this.lastError = undefined
    try {
      await this.pkg.prepare(controller.signal, (phase) => {
        this.phase = phase
      })
      controller.signal.throwIfAborted()
      await this.launch(id, controller.signal)
      controller.signal.throwIfAborted()
      void this.stopped?.then(() => owners.delete(id))
    } catch (err) {
      await this.stop()
      owners.delete(id)
      if (controller.signal.aborted) throw new ProjectProblem('已取消启动，可以稍后重试')
      if (err instanceof ProjectProblem) throw err
      throw new ProjectProblem(
        this.phase === 'verify' ? '运行包校验失败，请检查本机缓存' : '本地服务启动失败，请重试',
      )
    } finally {
      this.phase = undefined
      this.controller = undefined
    }
  }
  private async launch(id: string, signal: AbortSignal) {
    const dir = join(this.pkg.profile, 'checklist-' + digest(id))
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if ((await realpath(dir)) !== dir || this.disposed || Date.now() >= this.pkg.signed.expires)
      throw invalid()
    for (const name of await readdir(dir)) {
      const f = await lstat(join(dir, name))
      if (!/^checklist\.sqlite(-journal)?$/.test(name) || !f.isFile() || f.nlink !== 1)
        throw invalid()
    }
    const binary = join(this.folder, 'node')
    const profile = [
      '(version 1)',
      '(deny default)',
      '(import "dyld-support.sb")',
      '(allow file-map-executable (subpath "/usr/lib") (subpath "/System/Library") (subpath ' +
        JSON.stringify(this.folder) +
        '))',
      '(allow file-read-metadata (path-ancestors ' +
        JSON.stringify(this.folder) +
        ') (path-ancestors ' +
        JSON.stringify(dir) +
        '))',
      '(allow sysctl-read)',
      '(allow process-exec (literal ' + JSON.stringify(binary) + '))',
      '(allow file-read* (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu") (literal "/dev/urandom") (literal "/dev/null") (subpath ' +
        JSON.stringify(this.folder) +
        '))',
      '(allow file-read* file-write* (subpath ' + JSON.stringify(dir) + '))',
    ].join('\n')
    const nonce = randomBytes(32).toString('hex')
    if (this.disposed) throw failed()
    signal.throwIfAborted()
    const child = spawn(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        profile,
        binary,
        '--no-addons',
        '--max-old-space-size=64',
        '--no-global-search-paths',
        join(this.folder, 'checklist.cjs'),
        nonce,
      ],
      { cwd: dir, env: { LANG: 'C' }, stdio: 'pipe' },
    )
    this.child = child
    this.lastError = undefined
    this.stopped = new Promise<void>((resolve) => child.once('close', () => resolve()))
    const disconnect = () => {
      if (this.child !== child) return
      this.lastError = '后台服务连接已断开'
      void this.stop()
    }
    child.on('error', disconnect)
    child.once('exit', disconnect)
    child.stdin.on('error', disconnect)
    child.stdout.on('error', disconnect)
    child.stderr.resume()
    let input = Buffer.alloc(0)
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      input = Buffer.concat([input, chunk])
      if (input.length > 65537) return disconnect()
      const end = input.indexOf(10)
      if (end < 0) return
      if (end !== input.length - 1 || !this.waiting) return disconnect()
      this.receive(child, input.subarray(0, end))
      input = Buffer.alloc(0)
    })
    const hello = z
      .object({ ready: z.literal(nonce), protocol: z.literal('stdio-v1'), operations: operation })
      .strict()
    if (!hello.safeParse(await this.wait()).success || this.child !== child) {
      await this.stop()
      throw failed()
    }
    this.ready = true
  }
  async read() {
    const child = this.child
    if (!child || this.waiting || !this.ready) throw failed()
    const id = ++this.seq
    const reply = this.wait()
    child.stdin.write(JSON.stringify({ id, op: 'checks.list' }) + '\n')
    const parsed = result.safeParse(await reply)
    if (!parsed.success || parsed.data.id !== id || this.child !== child) {
      await this.stop()
      throw failed()
    }
    return parsed.data.items
  }
  async stop() {
    const child = this.child
    if (!child) return this.stopped
    const wasReady = this.ready
    this.ready = false
    this.child = undefined
    if (wasReady) this.onDisconnect?.()
    if (this.waiting) {
      clearTimeout(this.waiting.timer)
      this.waiting.reject()
      this.waiting = undefined
    }
    child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 1200)
    await this.stopped
    clearTimeout(timer)
  }
  dispose() {
    this.disposed = true
    this.cancel()
    this.onDisconnect = undefined
    void this.stop()
  }
}
