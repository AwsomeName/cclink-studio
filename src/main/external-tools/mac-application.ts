import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { ExternalToolProbeResult } from './external-tool-service'

const run = promisify(execFile)

export async function probeMacApplication(
  bundle: string,
  name: string,
  signal: AbortSignal,
  platform = process.platform,
  home = homedir(),
): Promise<ExternalToolProbeResult> {
  if (platform !== 'darwin')
    return { state: 'unusable', detail: '目前仅支持在 macOS 上指定应用打开。' }
  let found = false
  for (const path of [join('/Applications', bundle), join(home, 'Applications', bundle)]) {
    signal.throwIfAborted()
    try {
      if (!(await stat(path)).isDirectory()) continue
      found = true
      const { stdout } = await run(
        '/usr/bin/plutil',
        ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', join(path, 'Contents/Info.plist')],
        { signal, timeout: 1500, shell: false },
      )
      const executable = stdout.trim()
      if (!executable || basename(executable) !== executable) continue
      const binary = join(path, 'Contents/MacOS', executable)
      if (!(await stat(binary)).isFile()) continue
      await access(binary, constants.X_OK)
      return { state: 'ready', path }
    } catch {
      signal.throwIfAborted()
    }
  }
  return found
    ? { state: 'unusable', detail: name + ' 应用包不可用，请检查安装后重新选中该版本。' }
    : {
        state: 'missing',
        detail: '本机未检测到 ' + name + '。请安装 ' + name + ' 后重新选中该版本触发复检。',
      }
}

// 仅供主进程使用。应用取自检测结果，文件由调用方完成工作区和内容核验。
export async function openWithMacApplication(bundle: string, file: string, signal: AbortSignal) {
  const path = bundle.startsWith('~/') ? join(homedir(), bundle.slice(2)) : bundle
  if (process.platform !== 'darwin' || !isAbsolute(path) || !isAbsolute(file))
    throw Error('无法指定应用打开文件')
  await run('/usr/bin/open', ['-a', path, file], { signal, timeout: 10000, shell: false })
}
