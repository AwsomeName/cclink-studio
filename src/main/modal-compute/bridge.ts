import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findExecutable } from '../hosts/host-service'
import source from './bridge.py?raw'

export type ModalBridge = (
  request: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>

export class Unsubmitted extends Error {
  constructor(
    message: string,
    readonly volumeUnverified = false,
  ) {
    super(message)
  }
}

export function redact(text: string) {
  return text
    .replace(/\b(?:ak-|as-|sk-|ghp_|github_pat_)[\w-]+/gi, '[已隐藏]')
    .replace(/(?:token(?! new\b)|bearer|secret|password|api[_-]?key)[^\n]*/gi, '[已隐藏]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/g, '[已隐藏]')
}
export const cliBridge: ModalBridge = async (input, signal) => {
  const executable = findExecutable('modal') ?? join(homedir(), '.local/bin/modal')
  const line = (await readFile(executable, 'utf8').catch(() => '')).split('\n', 1)[0]
  // Keep the venv interpreter path (resolving its symlink would drop the SDK).
  const python = /^#!(\/.*\/python[0-9.]*)$/.exec(line)?.[1]
  if (!python)
    throw Error(
      '找不到 Modal Python CLI，请在本机终端运行 uv tool install modal 并执行 modal token new',
    )
  signal.throwIfAborted()
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'HOME',
    'PATH',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'SSL_CERT_FILE',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'no_proxy',
    'GRPC_PROXY',
    'grpc_proxy',
    'MODAL_CONFIG_PATH',
  ])
    if (process.env[key]) env[key] = process.env[key]
  return new Promise((resolve, reject) => {
    const child = execFile(
      python,
      ['-I', '-B', '-c', source],
      {
        env,
        cwd: homedir(),
        signal,
        maxBuffer: 1024 * 1024,
        timeout: ['fetch', 'run'].includes(String(input.action)) ? 300000 : 45000,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
      },
      (err, out) => {
        if (err)
          return reject(
            Error(
              err.killed
                ? 'Modal 请求超时，云端状态待核实'
                : 'Modal SDK 运行失败，请检查 CLI 与网络',
            ),
          )
        try {
          const value = JSON.parse(out)
          if (typeof value?.error === 'string') {
            const message = redact(value.error).slice(0, 500)
            return reject(
              value.unsubmitted === true
                ? new Unsubmitted(message, value.volumeUnverified === true)
                : Error(message),
            )
          }
          resolve(value)
        } catch {
          reject(Error('Modal 返回内容无效，请检查 SDK 版本'))
        }
      },
    )
    child.stdin?.on('error', () => {}).end(JSON.stringify(input))
  })
}
