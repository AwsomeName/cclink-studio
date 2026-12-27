import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, relative, resolve, sep, isAbsolute } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { CodexAppServer, CodexMessage } from './codex-app-server'
import type { WorkspaceCommand } from '../tools/workspace-command'
import { withinSource } from '../tools/space-source-protection'

/** Unlike a native approval, this profile cannot be replaced by a retry without sandbox. */
export function workspaceCommandProfile(root: string, protectedPaths: string[], scoped = false) {
  const filesystem: Record<string, 'read' | 'write'> = {
    [scoped ? ':minimal' : ':root']: 'read',
    [root]: 'write',
  }
  if (root === resolve(root, '..') || protectedPaths.some((p) => withinSource(root, p)))
    throw Error('工作目录与受保护目录重叠，不能签发命令沙箱')
  for (const name of ['.git', '.agents', '.codex', '.aws']) filesystem[join(root, name)] = 'read'
  for (const path of protectedPaths) filesystem[path] = 'read'
  return { id: 'studio-command-' + randomUUID(), filesystem }
}

type Running = {
  id: string
  done: Promise<void>
  result?: { exitCode?: number; error?: string }
  stdout: string
  stderr: string
  decoders: Record<'stdout' | 'stderr', StringDecoder>
  busy: boolean
  truncated: boolean
}

export class CodexWorkspaceCommands {
  private readonly pending = new Map<string, Running>()
  constructor(
    private server: Pick<CodexAppServer, 'request'>,
    private root: string,
    private profile: string,
    private live: () => boolean,
  ) {}

  observe(message: CodexMessage) {
    if (message.method !== 'command/exec/outputDelta') return
    const { processId, stream, deltaBase64, capReached } = message.params ?? {}
    const job = typeof processId === 'string' && this.pending.get(processId)
    if (!job || (stream !== 'stdout' && stream !== 'stderr') || typeof deltaBase64 !== 'string')
      return
    const output = job[stream] + job.decoders[stream].write(Buffer.from(deltaBase64, 'base64'))
    job.truncated ||= output.length > 65536 || capReached === true
    job[stream] = output.slice(0, 65536)
  }

  async run(input: WorkspaceCommand) {
    if (!this.live()) throw Error('RUN_EXPIRED 当前运行已结束或权限已变更，请重新申请')
    let job: Running
    if ('command' in input) {
      const cwd = await realpath(resolve(this.root, input.workdir ?? '.'))
      const rel = relative(this.root, cwd)
      if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
        throw Error('CWD_OUTSIDE 工作目录超出当前工作空间，请选择项目内目录')
      if (!this.live()) throw Error('RUN_EXPIRED 请求已失效，请重新申请')
      if (this.pending.size >= 12)
        throw Error('PROCESS_LIMIT 请先读取已完成的命令或停止不再使用的进程')
      const id = randomUUID()
      job = {
        id,
        done: Promise.resolve(),
        stdout: '',
        stderr: '',
        busy: false,
        truncated: false,
        decoders: { stdout: new StringDecoder(), stderr: new StringDecoder() },
      }
      this.pending.set(id, job)
      job.done = this.server
        .request<{ exitCode: number }>('command/exec', {
          command: ['/bin/zsh', input.login === false ? '-c' : '-lc', input.command],
          cwd,
          // macOS /usr/bin/git is an xcrun shim. The sandbox does not grant /tmp writes.
          env: { XCRUN_NO_CACHE: '1' },
          permissionProfile: this.profile,
          processId: id,
          streamStdoutStderr: true,
          streamStdin: input.interactive || input.tty,
          tty: input.tty,
          timeoutMs: 600000,
          outputBytesCap: 1_048_576,
        })
        .then(
          (result) => {
            job.stdout += job.decoders.stdout.end()
            job.stderr += job.decoders.stderr.end()
            job.result = Number.isInteger(result.exitCode)
              ? { exitCode: result.exitCode }
              : { error: '执行器未返回退出码' }
          },
          () => {
            job.result = { error: '命令执行通道异常或超时，未确认执行结果，请先核对工作区' }
          },
        )
    } else {
      const current = this.pending.get(input.processId)
      if (!current || current.busy)
        throw Error('PROCESS_UNAVAILABLE 进程已结束、正在读取或不属于本轮')
      if (current.result && (input.stop || input.stdin || input.closeStdin))
        throw Error('PROCESS_UNAVAILABLE 进程已结束，本次操作未执行。请只读取剩余输出和退出状态')
      job = current
    }
    job.busy = true
    try {
      if ('processId' in input && !job.result) {
        if (input.stop) await this.server.request('command/exec/terminate', { processId: job.id })
        else if (input.stdin || input.closeStdin)
          await this.server.request('command/exec/write', {
            processId: job.id,
            deltaBase64: Buffer.from(input.stdin ?? '').toString('base64'),
            closeStdin: input.closeStdin,
          })
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          job.done,
          new Promise<void>((r) => {
            timer = setTimeout(r, input.yieldMs)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      const { stdout, stderr, truncated, result } = job
      job.stdout = job.stderr = ''
      job.truncated = false
      if (result) this.pending.delete(job.id)
      return { stdout, stderr, truncated, ...(result ?? { processId: job.id }) }
    } finally {
      job.busy = false
    }
  }

  stop() {
    for (const job of this.pending.values())
      if (!job.result)
        void this.server.request('command/exec/terminate', { processId: job.id }).catch(() => {})
    this.pending.clear()
  }
}
