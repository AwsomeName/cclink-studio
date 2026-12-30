import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const hashFile = (path) =>
  existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : ''

/** 下载官方 Windows 程序并核对登记值，供 electron-builder 放进安装包。 */
export async function prepareWindowsOpenCode(root) {
  const pin = JSON.parse(
    readFileSync(join(root, 'src/main/runtime-components/windows-opencode.json'), 'utf8'),
  )
  const directory = join(root, 'dist/windows-opencode/x64')
  const program = join(directory, 'opencode.exe')
  if (hashFile(program) !== pin.binary) {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
    // baseline 版本兼容没有 AVX2 的老电脑。
    const response = await fetch(
      `https://github.com/anomalyco/opencode/releases/download/v${pin.version}/opencode-windows-x64-baseline.zip`,
      { signal: AbortSignal.timeout(10 * 60_000) },
    )
    if (!response.ok) throw new Error(`OpenCode 下载失败 HTTP ${response.status}`)
    const archive = join(root, 'dist/windows-opencode/archive.zip')
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()))
    if (hashFile(archive) !== pin.sha256) throw new Error('OpenCode 压缩包校验不符')
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), [
      '-xf',
      archive,
      '-C',
      directory,
      'opencode.exe',
    ])
    rmSync(archive)
    if (hashFile(program) !== pin.binary) throw new Error('OpenCode 程序校验不符')
  }
  copyFileSync(
    join(root, 'resources/licenses/opencode-LICENSE.txt'),
    join(directory, 'LICENSE.txt'),
  )
  return pin
}
