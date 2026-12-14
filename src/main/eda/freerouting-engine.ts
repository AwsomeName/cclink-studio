import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { freeroutingExecutable } from '../external-tools/freerouting-component'
export interface EngineProgress {
  message: string
  initial?: number
  remaining?: number
  engineViolations?: number
}
export async function routeDsn(
  dsn: string,
  signal: AbortSignal,
  progress: (info: EngineProgress) => void,
) {
  const executable = await freeroutingExecutable()
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'cclink-freerouting-'))
  try {
    await writeFile(join(dir, 'board.dsn'), dsn, { mode: 0o600 })
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          '(version 1)(allow default)(deny network*)',
          executable,
          '--user_data_path=' + dir,
          '--usage_and_diagnostic_data.disable_analytics=true',
          '--router.max_threads=1',
          '-de',
          join(dir, 'board.dsn'),
          '-do',
          join(dir, 'board.ses'),
        ],
        { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let tail = '',
        failure = ''
      const onLine = (s: string) => {
        tail = s.slice(-800)
        if (!failure && /\b(ERROR|Exception)\b/.test(s)) failure = tail
        const start = s.match(/stage started.*?for (\d+) unrouted/)
        const pass = s.match(/(Auto-routing|Optimizer) pass #(\d+)/i)
        const score = s.match(/\((\d+) unrouted and (\d+) violation/)
        if (start)
          progress({
            initial: Number(start[1]),
            remaining: Number(start[1]),
            message: '正在连接网络',
          })
        if (pass || score)
          progress({
            message: pass
              ? `${pass[1] === 'Optimizer' ? '优化' : '布线'}第 ${pass[2]} 轮`
              : '正在整理布线结果',
            ...(score ? { remaining: Number(score[1]), engineViolations: Number(score[2]) } : {}),
          })
      }
      createInterface({ input: child.stdout }).on('line', onLine)
      createInterface({ input: child.stderr }).on('line', onLine)
      const cancel = () => {
        child.kill('SIGKILL')
      }
      process.once('exit', cancel)
      signal.addEventListener('abort', cancel, { once: true })
      child.on('error', reject)
      child.once('close', (code) => {
        process.removeListener('exit', cancel)
        signal.removeEventListener('abort', cancel)
        if (signal.aborted) reject(new Error('已取消'))
        else if (code !== 0) reject(new Error('FreeRouting 退出：' + (failure || tail)))
        else resolve()
      })
      if (signal.aborted) cancel()
    })
    signal.throwIfAborted()
    const file = join(dir, 'board.ses')
    if ((await stat(file)).size > 128 * 1024 * 1024) throw new Error('SES 文件超过 128 MB')
    return await readFile(file, 'utf8')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
