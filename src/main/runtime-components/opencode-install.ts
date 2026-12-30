import { bundledOpenCode, windowsReleases } from './windows-opencode'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pipeline } from 'node:stream/promises'
import { probeOpenCode } from '../agent-core/backends/opencode-acp'

const execute = promisify(execFile)
// Reviewed distribution pins. The renderer and upstream "latest" cannot supply a new executable.
export const macReleases = [
  {
    version: '2.6.4',
    size: 113260601,
    sha256: '48cf893a28a3df18c03a541a2174dfe35fd0cdb316ceb841544500bcfaafc197',
    binary: 'e0b1bf9d9ff274667f11b3041672dd6ecde25e3ddd6dab2b178c3e7cdfb88593',
  },
  {
    version: '2.6.3',
    size: 112503403,
    sha256: '71c7051112ad19fe2d4ed7c4351fe5c77180a74cbe69372ab43ab3c65dfedf4e',
    binary: '99a61f3dac81fe531319c2f9212927d53d52d69cf7d70993a1aed650a9587bae',
  },
]
const windows = process.platform === 'win32'
export const releases = windows
  ? windowsReleases
  : process.platform === 'darwin' && process.arch === 'arm64'
    ? macReleases
    : []
type Release = (typeof releases)[number]
type Progress = (phase: string, percent?: number) => void

export async function verifyBinary(path: string, entry: Release) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 }))
    hash.update(chunk)
  if (hash.digest('hex') !== entry.binary) throw Error('OpenCode 程序校验失败，请重新安装')
  if (windows) return
  await execute('/usr/bin/codesign', ['--verify', '--strict', path], { timeout: 15000 })
}

export async function activeRelease(root: string) {
  if (windows)
    return access(bundledOpenCode()).then(
      () => releases[0],
      () => undefined,
    )
  const version = await readFile(join(root, 'active'), 'utf8').catch(() => '')
  return releases.find((entry) => entry.version === version)
}
export const program = (root: string, entry: Release) =>
  windows ? bundledOpenCode() : join(root, entry.version, 'opencode')

async function download(entry: Release, path: string, signal: AbortSignal, progress: Progress) {
  const url =
    'https://github.com/anomalyco/opencode/releases/download/v' +
    entry.version +
    '/opencode-darwin-arm64.zip'
  const opts = {
    redirect: 'manual' as const,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15 * 60 * 1000)]),
  }
  let response = await fetch(url, opts)
  if (response.status === 302) {
    const asset = new URL(response.headers.get('location') ?? '')
    if (
      asset.origin !== 'https://release-assets.githubusercontent.com' ||
      asset.username ||
      asset.password
    )
      throw Error('OpenCode 下载地址未获信任')
    response = await fetch(asset, opts)
  }
  if (!response.ok || !response.body) throw Error('OpenCode 下载失败 HTTP ' + response.status)
  const hash = createHash('sha256')
  let size = 0
  const body = response.body
  async function* chunks() {
    const reader = body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > entry.size) throw Error('安装包超出登记大小')
        hash.update(value)
        progress('下载中', Math.floor((size * 100) / entry.size))
        yield value
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  await pipeline(chunks(), createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
  progress('校验中')
  if (size !== entry.size || hash.digest('hex') !== entry.sha256)
    throw Error('OpenCode 安装包校验失败')
}

export async function installOpenCode(
  root: string,
  entry: Release,
  signal: AbortSignal,
  progress: Progress,
) {
  if (windows) throw Error('内置 OpenCode 缺失或损坏，请重新安装 Studio')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const space = await statfs(root)
  if (space.bavail * space.bsize < entry.size + 600 * 1024 ** 2)
    throw Error('可用磁盘空间不足，请至少预留 750 MB')
  const stage = await mkdtemp(join(root, '.install-'))
  try {
    const zip = join(stage, 'archive.zip')
    await download(entry, zip, signal, progress)
    progress('解包中')
    await execute('/usr/bin/unzip', ['-qq', zip, 'opencode', '-d', stage], {
      timeout: 60000,
      signal,
      env: { PATH: '/usr/bin:/bin' },
    })
    const file = join(stage, 'opencode')
    await chmod(file, 0o700)
    await verifyBinary(file, entry)
    progress('验证 ACP 连接')
    const models = await probeOpenCode(file, entry.version, join(stage, 'probe'), signal)
    await writeFile(join(stage, 'models.json'), JSON.stringify(models), { mode: 0o600 })
    signal.throwIfAborted()
    progress('启用中')
    await mkdir(join(root, entry.version), { recursive: true, mode: 0o700 })
    await rename(file, program(root, entry))
    await rename(join(stage, 'models.json'), join(root, entry.version, 'models.json'))
    await writeFile(join(stage, 'active'), entry.version, { mode: 0o600 })
    await rename(join(stage, 'active'), join(root, 'active'))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
