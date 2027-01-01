import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { kagglePrivate, kaggleLog, type KaggleLog } from '../../shared/kaggle-compute'
import { computeEnvironment, computeInterpreter } from '../cloud-compute/python'
import { findExecutable } from '../hosts/host-service'
import bridge from './bridge.py?raw'
import redaction from './redact.py?raw'
import { redact } from './redact'
export { redact }
const source = redaction + '\n' + bridge

export class CliMissing extends Error {}
export type Operation =
  | 'probe'
  | 'quota'
  | 'stage'
  | 'createDataset'
  | 'datasetStatus'
  | 'push'
  | 'status'
  | 'output'
  | 'logs'
  | 'deleteKernel'
  | 'deleteDataset'
  | 'publish'
export type KaggleBridge = (
  op: Operation,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  log?: (data: KaggleLog) => void,
  authorize?: () => void,
  dispatched?: () => Promise<void>,
) => Promise<unknown>
const frame = z.strictObject({
  v: z.literal(1),
  requestId: z.string(),
  kind: z.enum(['result', 'error', 'log', 'write', 'upload', 'dispatch']),
  value: z.unknown(),
})
export function cliBridge(inWorkspace: (path: string) => boolean): KaggleBridge {
  return async (op, payload, signal, log, authorize, dispatched) => {
    let sent = false
    try {
      const path = findExecutable('kaggle') ?? join(homedir(), '.local/bin/kaggle')
      const invalid = new CliMissing('未检测到可信的 Kaggle Python CLI')
      const { python } = await computeInterpreter(path, 'kaggle', invalid)
      for (const file of [path, python, await realpath(path), await realpath(python)]) {
        const dir = await realpath(dirname(file)),
          info = await stat(dir)
        if (
          inWorkspace(dir) ||
          info.mode & 0o022 ||
          (info.uid !== 0 && info.uid !== process.getuid?.())
        )
          throw invalid
      }
      const requestId = randomUUID()
      const input = JSON.stringify({
        ...payload,
        v: 1,
        requestId,
        op,
        ...kagglePrivate.parse({ is_private: true, public: false }),
      })
      if (Buffer.byteLength(input) > 256 * 1024) throw Error('请求过大')
      signal.throwIfAborted()
      return await new Promise((resolve, reject) => {
        const child = spawn(python, ['-I', '-B', '-c', source], {
          cwd: homedir(),
          env: computeEnvironment(),
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        const timeout =
          op === 'logs'
            ? log
              ? 90000
              : 15000
            : op === 'output' || op === 'publish'
              ? 1800000
              : ['createDataset', 'push'].includes(op)
                ? 300000
                : 45000
        let receipt: Promise<void> | undefined
        let failure: Error | undefined,
          pending = '',
          result: z.infer<typeof frame> | undefined,
          last: KaggleLog | undefined
        const stop = (message: string) => {
          failure = Error(message)
          child.kill('SIGKILL')
        }
        const abort = () => stop('Kaggle 请求中断')
        signal.addEventListener('abort', abort, { once: true })
        const timer = setTimeout(() => stop('Kaggle 请求超时'), timeout)
        child.on('error', () => stop('Kaggle 启动失败'))
        child.stdin.on('error', () => {}).write(input + '\n')
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          timer.refresh()
          pending += chunk
          try {
            let index
            while ((index = pending.indexOf('\n')) >= 0) {
              if (result || index > 256 * 1024) throw Error()
              const f = frame.parse(JSON.parse(pending.slice(0, index)))
              pending = pending.slice(index + 1)
              if (f.requestId !== requestId) throw Error()
              if (f.kind === 'write' || f.kind === 'upload') {
                if (f.kind === 'upload' && (sent || op !== 'createDataset')) throw Error()
                if (!authorize || f.value !== op || failure || (sent && op === 'publish'))
                  throw Error()
                const consent = () => {
                  if (failure) return
                  try {
                    signal.throwIfAborted()
                    authorize()
                    sent = f.kind === 'write'
                    child.stdin.write('ok\n')
                  } catch (e) {
                    stop(e instanceof Error ? e.message : '写入授权已失效')
                  }
                }
                if (receipt) void receipt.then(consent)
                else consent()
              } else if (f.kind === 'dispatch') {
                if (!sent || op !== 'createDataset' || f.value !== op) throw Error()
                receipt ??= dispatched?.().catch(() => stop('临时集创建记录保存失败'))
              } else if (f.kind === 'log') {
                last = kaggleLog.parse(f.value)
                log?.(last)
              } else result = f
            }
            if (pending.length > 256 * 1024) throw Error()
          } catch {
            stop('Kaggle 回包无效')
          }
        })
        child.once('close', async (code) => {
          clearTimeout(timer)
          await receipt
          signal.removeEventListener('abort', abort)
          if (last && !log && failure?.message === 'Kaggle 请求超时')
            return resolve({ ...last, truncated: true })
          if (failure || code !== 0 || pending || !result)
            return reject(failure ?? Error('Kaggle 请求未收到回执'))
          if (result.kind === 'error') {
            const retry = z
              .strictObject({ status: z.literal(429), retryAfter: z.number().int().nonnegative() })
              .safeParse(result.value)
            if (retry.success)
              return reject(Object.assign(Error('429 ' + retry.data.retryAfter), retry.data))
            return reject(Error(redact(String(result.value)).slice(0, 500)))
          }
          resolve(result.value)
        })
      })
    } catch (error) {
      if (!sent && error instanceof Error && (op === 'push' || op === 'createDataset'))
        throw Object.assign(error, { unsubmitted: true })
      throw error
    }
  }
}
