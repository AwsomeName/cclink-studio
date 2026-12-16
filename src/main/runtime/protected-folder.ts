import { spawn } from 'node:child_process'
import { once } from 'node:events'

/** 正在等系统放行的子进程（各自成组）；退出时一并结束，不留在后台。 */
const pending = new Set<number>()
process.once('exit', () => {
  for (const group of pending) {
    try {
      process.kill(-group, 'SIGTERM')
    } catch {
      // 已经结束
    }
  }
})

/**
 * 访问 macOS 受保护的用户文件夹（桌面、文稿）。
 * 系统可能把这类访问挂起很久，例如等用户回答权限询问；而 Node 在进程结束前会等所有未完成的
 * fs 操作，直接用 fs 会让 Studio 退不出去。放进子进程后，退出时不再等它。
 */
async function shell(script: string, ...args: string[]): Promise<void> {
  const child = spawn('/bin/sh', ['-c', script, 'sh', ...args], {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  })
  const { pid } = child
  if (pid) pending.add(pid)
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  try {
    const [exitCode] = (await once(child, 'close')) as [number | null]
    if (exitCode === 0) return
  } finally {
    if (pid) pending.delete(pid)
  }
  const code = stderr.includes('Operation not permitted')
    ? 'EPERM'
    : stderr.includes('Permission denied')
      ? 'EACCES'
      : stderr.includes('No such file or directory')
        ? 'ENOENT'
        : 'EIO'
  throw Object.assign(new Error(`受保护文件夹访问失败: ${code}`), { code })
}

export function assertFolderReadable(directory: string): Promise<void> {
  return shell('/bin/ls "$1" >/dev/null', directory)
}

export function assertFolderWritable(directory: string): Promise<void> {
  return shell(
    '/bin/ls "$1" >/dev/null && { [ -w "$1" ] || { echo "Permission denied" >&2; exit 1; }; }',
    directory,
  )
}

/**
 * 把已写好的文件复制到目标位置；先写临时文件再改名，不会留下半份内容。
 * macOS 会挂起对其他应用写过的文件的覆盖，所以临时文件名每次不同，被中止时自行删除。
 */
export function replaceFileFrom(source: string, target: string): Promise<void> {
  return shell(
    'draft="$2.$$.tmp"; trap \'rm -f "$draft"\' EXIT; trap "exit 1" TERM; ' +
      'mkdir -p "$(dirname "$2")" && cp "$1" "$draft" && mv -f "$draft" "$2"',
    source,
    target,
  )
}
