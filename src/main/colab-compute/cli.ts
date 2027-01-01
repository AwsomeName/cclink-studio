import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { findExecutable } from '../hosts/host-service'
import { authRequired, diagnostic } from './colab-cli-parser'

export class ColabError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}
export function executable() {
  const binary = findExecutable('colab')
  if (binary) return binary
  const uv = join(homedir(), '.local/bin/colab')
  try {
    accessSync(uv, constants.X_OK)
    return uv
  } catch {
    throw new ColabError('CLI_UNAVAILABLE', '本机未安装 colab，请在终端安装 google-colab-cli')
  }
}
export type Command = (args: string[], signal?: AbortSignal) => Promise<string>
export const runCli: Command = async (args, signal) => {
  const file = executable()
  signal?.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const long = ['exec', 'run', 'download', 'upload'].includes(args[0])
    // Drain the pipes even for verbose training. Wait for close before starting cleanup.
    const child = spawn(file, args, {
      cwd: homedir(),
      env: { ...process.env, NO_COLOR: '1', TERM: 'dumb' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const limit = 4 * 1024 * 1024
    let out = '',
      stderr = '',
      overflow = false,
      timedOut = false
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (out.length + chunk.length > limit) overflow = true
      if (out.length < limit) out += chunk.slice(0, limit - out.length)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-16384)
    })
    let kill: ReturnType<typeof setTimeout> | undefined
    const abort = () => {
      if (kill) return
      child.kill()
      kill = setTimeout(() => child.kill('SIGKILL'), 3000)
    }
    signal?.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(
      () => {
        timedOut = true
        abort()
      },
      long ? 12 * 3600_000 : args[0] === 'new' ? 180_000 : 30_000,
    )
    let spawnError: NodeJS.ErrnoException | undefined
    child.on('error', (e) => {
      spawnError = e
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      clearTimeout(kill)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) return reject(signal.reason)
      if (timedOut) return reject(new ColabError('CLI_FAILED', 'colab ' + args[0] + ' 执行超时'))
      if (code === 0 && !spawnError) {
        if (overflow && !long) return reject(new ColabError('CLI_FAILED', 'colab 探测输出过长'))
        return resolve(out)
      }
      const raw = stderr + '\n' + out
      if (authRequired(raw))
        return reject(new ColabError('AUTH_REQUIRED', '请在本机终端运行 colab whoami 完成登录'))
      reject(
        new ColabError(
          spawnError?.code === 'ENOENT' ? 'CLI_UNAVAILABLE' : 'CLI_FAILED',
          diagnostic(raw) || 'colab ' + args[0] + ' 执行失败',
        ),
      )
    })
  })
}
