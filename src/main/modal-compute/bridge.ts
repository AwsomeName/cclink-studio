import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { computeEnvironment, computeInterpreter } from '../cloud-compute/python'
import { findExecutable } from '../hosts/host-service'
import source from './bridge.py?raw'

export type ModalBridge = (
  request: Record<string, unknown>,
  signal: AbortSignal,
  cliPath?: string,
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
    .replace(/https?:\/\/[^/\s:@]+:[^/\s@]+@/gi, '[已隐藏]@')
    .replace(/\b(?:ak-|as-|sk-|ghp_|hf_|github_pat_)[\w-]+/gi, '[已隐藏]')
    .replace(
      /(?:authorization|cookie|signature|token(?! new\b)|bearer|secret|password|api[_-]?key)[^\n]*/gi,
      '[已隐藏]',
    )
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/g, '[已隐藏]')
}
export class ModalCliMissing extends Error {}

export async function modalInterpreter(path: string) {
  return computeInterpreter(
    path,
    'modal',
    new ModalCliMissing('未检测到有效的 Modal Python CLI，请检查 modal 可执行文件路径和权限'),
  )
}

export const cliBridge: ModalBridge = async (input, signal, cliPath) => {
  const { python, executable } = await modalInterpreter(
    cliPath ?? findExecutable('modal') ?? join(homedir(), '.local/bin/modal'),
  )
  if (cliPath && cliPath !== executable)
    throw new ModalCliMissing('自定义 Modal CLI 路径已变化，请重新选择可信入口')
  signal.throwIfAborted()
  const env = computeEnvironment()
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
