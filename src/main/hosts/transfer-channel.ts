import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { fileEntry, folderView, type FileEntry } from '../../shared/ipc/host-transfer'
import { peerProgram } from './transfer-peer'

const messages = {
  sidecar: '目标旁有同名的 ._ 文件，外置盘可能连带替换它。请保留两份或另选目录',
  parent: '目标目录已被替换，请核对目录后重新发起复制',
  encoding: '文件名不是有效的 UTF-8 编码，请在源主机上重命名后重试',
  offline: '主机离线或网络中断，请检查地址、网络和跳板机后重试',
  login: 'SSH 连接被拒绝，请检查端口。Mac 请打开系统设置 → 通用 → 共享 → 远程登录',
  auth: 'SSH 认证失败，请先配置免密登录。使用跳板机时也需配置跳板机免密',
  fingerprint: '尚未确认 SSH 指纹，请打开 SSH 终端核对后重新连接',
  changedKey: '主机指纹已变化，已阻止连接。请核实主机身份后再连接',
  denied: '没有权限访问此目录或文件',
  privacy:
    'Mac 隐私保护阻止访问。请在该 Mac 打开系统设置 → 通用 → 共享 → 远程登录 ⓘ → 允许远程用户完全访问磁盘，再重新读取',
  link: '不复制符号链接和特殊文件，请选择普通文件或文件夹',
  unsupported: '目标卷不支持安全创建和替换文件，请选择其他磁盘',
  full: '目标存储空间已满，请释放空间后继续',
  space: '无法检查目标剩余空间',
  foreign: '临时文件身份或长度异常，已停止操作',
  exists: '目标已存在同名文件或文件夹',
  missing: '找不到该文件或目录，请刷新后重试',
  busy: '文件仍在使用，请稍后继续',
  changed: '源文件已变动，请重新复制',
  mismatch: '完整性核对未通过，请重新复制',
  limit: '目录过大，单次最多处理 20000 项，请分批复制',
  io: '文件读写失败，请检查磁盘及目录权限',
  runtime: '需要系统 Perl 及 JSON::PP、Digest::SHA 等核心模块',
  host: '主机不存在、配置已变化或系统 SSH 不可用，请检查主机设置',
  localPrivacy: 'Mac 隐私保护阻止访问，请在系统设置中检查 Studio 的文件与文件夹访问权限',
  state: '任务记录不可用或写入失败，请检查本机磁盘',
  protocol: '主机返回的数据无效，请检查登录脚本和文件名编码',
  self: '不能复制到同一目录或文件夹自身内部',
}
export class TransferError extends Error {
  constructor(
    readonly code: keyof typeof messages,
    detail?: string,
  ) {
    super(detail ?? messages[code])
  }
}
export function connectionError(stderr: string) {
  const code = /REMOTE HOST IDENTIFICATION HAS CHANGED|HOST KEY HAS CHANGED/i.test(stderr)
    ? 'changedKey'
    : /Host key verification failed|host key is known/i.test(stderr)
      ? 'fingerprint'
      : /Permission denied|Authentication failed|Too many authentication/i.test(stderr)
        ? 'auth'
        : /Connection refused/i.test(stderr)
          ? 'login'
          : /perl|Can't locate .*\.pm/i.test(stderr)
            ? 'runtime'
            : 'offline'
  return new TransferError(code)
}
export type Launch = (host: string) => { command: string; args: string[] }
const one = z.literal(1)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const identity = z.string().min(1).max(256)
const remoteCommand = "exec /usr/bin/perl -e '" + peerProgram.replaceAll("'", "'\\''") + "'"

// One request at a time on each duplex stream. JSON headers are followed by exactly
// size-offset bytes. Waiting for each write callback bounds memory even on slow links.
export class TransferChannel {
  private child: ChildProcessWithoutNullStreams
  private stderr = ''
  private pending: Buffer = Buffer.alloc(0)
  private stream: AsyncIterator<Buffer>
  private closed: Promise<void>
  private timer?: NodeJS.Timeout
  private stopped = false
  private ready = false
  private finishRequest = false
  private abortRequested = false
  constructor(
    private readonly host: string,
    launch: Launch,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    let spec
    try {
      spec =
        host === 'local' ? { command: '/usr/bin/perl', args: ['-e', peerProgram] } : launch(host)
    } catch {
      throw new TransferError('host')
    }
    const child = (this.child = spawn(
      spec.command,
      host === 'local' ? spec.args : [...spec.args, remoteCommand],
      { stdio: 'pipe', windowsHide: true },
    ))
    this.stream = child.stdout[Symbol.asyncIterator]()
    child.stderr.on('data', (b) => {
      this.stderr = (this.stderr + String(b)).slice(-8192)
    })
    child.stdin.on('error', () => {})
    child.on('error', () => {
      this.stderr = host === 'local' ? 'perl unavailable' : 'ssh unavailable'
    })
    const abort = () => {
      // Do not cut the peer between O_EXCL and the reply that identifies our
      // file. Payload streaming and hashing are still killed immediately.
      if (this.finishRequest) {
        this.abortRequested = true
        this.timer = setTimeout(() => void this.close(), 10000)
      } else void this.close()
    }
    signal.addEventListener('abort', abort, { once: true })
    this.closed = new Promise((resolve) =>
      child.once('close', () => {
        clearTimeout(this.timer)
        signal.removeEventListener('abort', abort)
        resolve()
      }),
    )
  }
  close() {
    if (!this.stopped) {
      this.stopped = true
      clearTimeout(this.timer)
      this.child.stdin.destroy()
      this.child.kill('SIGKILL')
      this.child.stdout.destroy()
    }
    return this.closed
  }
  private async write(data: Buffer | string) {
    try {
      await new Promise<void>((resolve, reject) =>
        this.child.stdin.write(data, (e) => (e ? reject(e) : resolve())),
      )
    } catch {
      await this.reply(one)
      throw connectionError(this.stderr)
    }
  }
  private async fill() {
    if (this.pending.length) return
    const next = await this.stream.next().catch(() => null)
    if (!next || next.done) throw connectionError(this.stderr)
    this.pending = next.value
  }
  private async reply<T>(schema: z.ZodType<T>): Promise<T> {
    const parts: Buffer[] = []
    let length = 0
    for (;;) {
      await this.fill()
      const end = this.pending.indexOf(10)
      parts.push(end < 0 ? this.pending : this.pending.subarray(0, end))
      length += this.pending.length
      this.pending = end < 0 ? Buffer.alloc(0) : this.pending.subarray(end + 1)
      if (length > 16000000) throw new TransferError('limit')
      if (end >= 0) break
    }
    let data
    try {
      data = JSON.parse(Buffer.concat(parts).toString())
    } catch {
      throw new TransferError('protocol')
    }
    if (typeof data?.error === 'string' && Object.hasOwn(messages, data.error))
      throw new TransferError(
        this.host === 'local' && data.error === 'privacy' ? 'localPrivacy' : data.error,
      )
    const parsed = schema.safeParse(data)
    if (!parsed.success) throw new TransferError('protocol')
    return parsed.data
  }
  private async call<T>(request: { op: string; [key: string]: unknown }, schema: z.ZodType<T>) {
    try {
      // Wait for our foreground peer before interpreting stdout as protocol data.
      // The deadline covers login only. A successful fsync can take over a minute.
      if (!this.ready) {
        this.timer = setTimeout(() => void this.close(), 60000)
        let banner = ''
        while (true) {
          await this.fill()
          const end = this.pending.indexOf(10)
          banner += this.pending.subarray(0, end < 0 ? undefined : end + 1).toString('latin1')
          this.pending = end < 0 ? Buffer.alloc(0) : this.pending.subarray(end + 1)
          if (banner.length > 65536) throw new TransferError('protocol')
          if (banner.endsWith('\nCCLINK-XFER-1\n')) break
        }
        clearTimeout(this.timer)
        this.ready = true
      }
      this.finishRequest = ['strategy', 'create', 'commit'].includes(request.op)
      await this.write(JSON.stringify(request) + '\n')
      return await this.reply(schema)
    } finally {
      clearTimeout(this.timer)
      this.finishRequest = false
      if (this.abortRequested) void this.close()
    }
  }
  list(path?: string) {
    return this.call({ op: 'list', path }, folderView)
  }
  children(path: string) {
    return this.call({ op: 'children', path }, z.array(fileEntry).max(20000))
  }
  space(path: string) {
    return this.call(
      { op: 'space', path },
      z.object({ free: z.number().int().nonnegative(), ancestors: z.array(identity).max(2048) }),
    )
  }
  stat(path: string, parent?: string) {
    return this.call({ op: 'stat', path, parent }, fileEntry.nullable())
  }
  mkdir(path: string, parent?: string) {
    return this.call({ op: 'mkdir', path, parent }, one)
  }
  strategy(path: string) {
    return this.call({ op: 'strategy', path, nonce: randomUUID() }, z.enum(['link', 'reserve']))
  }
  directory(path: string, attributes: Pick<FileEntry, 'key' | 'mode' | 'mtime'>) {
    return this.call(
      { op: 'directory', path, id: attributes.key, mode: attributes.mode, mtime: attributes.mtime },
      one,
    )
  }
  first(path: string, id: string) {
    return this.call({ op: 'first', path, id }, z.number().int().min(0).max(255))
  }
  create(path: string, first?: number) {
    return this.call({ op: 'create', path, first }, identity)
  }
  discard(path: string, id: string) {
    return this.call({ op: 'discard', path, id }, one)
  }
  unreserve(path: string, token: string) {
    return this.call({ op: 'unreserve', path, token }, one)
  }
  commit(
    path: string,
    id: string,
    size: number,
    to: string,
    replace: string | undefined,
    file: FileEntry,
    token?: string,
    parent?: string,
  ) {
    return this.call(
      {
        op: 'commit',
        path,
        id,
        size,
        to,
        replace,
        mode: file.mode,
        mtime: file.mtime,
        token,
        parent,
      },
      z.union([one, z.literal(0)]),
    )
  }
  async relay(
    path: string,
    file: FileEntry,
    dest: TransferChannel,
    part: string,
    id: string,
    offset: number,
    onBytes: (n: number) => void,
    verifying: () => void,
  ) {
    const { size } = file
    await Promise.all([
      dest.call({ op: 'write', path: part, id, size, offset }, one),
      this.call({ op: 'read', path, id: file.key, size, offset }, one),
    ])
    const hash = createHash('sha256')
    for (let pos = offset; pos < size; ) {
      await this.fill()
      const buf = this.pending.subarray(0, size - pos)
      this.pending = this.pending.subarray(buf.length)
      hash.update(buf)
      await dest.write(buf)
      pos += buf.length
      onBytes(pos)
    }
    const [expected] = await Promise.all([this.reply(digest), dest.reply(one)])
    if (!offset && hash.digest('hex') !== expected) throw new TransferError('mismatch')
    verifying()
    // The writer rereads the synced file immediately after acknowledging it.
    if ((await dest.reply(digest)) !== expected) throw new TransferError('mismatch')
  }
}
