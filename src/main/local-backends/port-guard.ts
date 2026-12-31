import { createServer } from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
export type Listener = { pid: number; name: string; port: number; host: string }
export async function listeners(port?: number, pids?: number[]) {
  if (!port && !pids?.length) return []
  const { stdout } = await run(
    '/usr/sbin/lsof',
    [
      '-nP',
      ...(pids ? ['-a', '-p', pids.join(',')] : []),
      port ? '-iTCP:' + port : '-iTCP',
      '-sTCP:LISTEN',
      '-Fpcn',
    ],
    { timeout: 1800 },
  ).catch((e) => {
    // lsof exits 1 when any requested PID has gone, while still listing the others.
    if (e.code === 1 && !e.stderr) return { stdout: String(e.stdout ?? '') }
    throw Error('无法核验监听端口')
  })
  let pid = 0,
    name = ''
  const result: Listener[] = []
  for (const field of stdout.split('\n')) {
    if (field.startsWith('p')) pid = Number(field.slice(1))
    if (field.startsWith('c')) name = field.slice(1)
    if (field.startsWith('n')) {
      const i = field.lastIndexOf(':')
      result.push({ pid, name, host: field.slice(1, i), port: Number(field.slice(i + 1)) })
    }
  }
  return result
}
export async function busy(port: number) {
  const [owner] = await listeners(port)
  if (owner) return owner
  for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) {
    const free = await new Promise<boolean>((resolve) => {
      const server = createServer((s) => s.destroy())
      server.once('error', (e: NodeJS.ErrnoException) =>
        resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'),
      )
      server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)))
    })
    if (!free) return { port, pid: 0, name: '无法读取占用者', host }
  }
}
export function conflict(owner: Listener) {
  return (
    '端口 ' +
    owner.port +
    ' 正被 ' +
    owner.name +
    (owner.pid ? '（PID ' + owner.pid + '）' : '') +
    ' 使用。请先停止它，或修改本服务的端口。'
  )
}
