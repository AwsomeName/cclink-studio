import { constants } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { readAuthorizedFile } from '../fs/authorized-file'
import type { FileService } from '../fs/file-service'
import type { ExternalToolProbeResult } from './external-tool-service'

const manifestLimit = 128 * 1024
type Files = Pick<FileService, 'readBoundedUtf8' | 'resolveLocalFile'>

function packageVersion(text: string): string {
  const { name, version, bin } = JSON.parse(text)
  if (
    name !== 'wrangler' ||
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version) ||
    !['bin/wrangler.js', './bin/wrangler.js'].includes(bin?.wrangler)
  )
    throw Error('Invalid Wrangler package')
  return version
}

// A dangling symlink is evidence of a damaged installation, not an absent dependency.
async function present(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

const managers = [
  {
    name: 'npm',
    locks: ['package-lock.json', 'npm-shrinkwrap.json'],
    add: 'npm install --save-dev wrangler',
    frozen: 'npm ci',
  },
  {
    name: 'pnpm',
    locks: ['pnpm-lock.yaml'],
    add: 'pnpm add -D wrangler',
    frozen: 'pnpm install --frozen-lockfile',
  },
  {
    name: 'yarn',
    locks: ['yarn.lock'],
    add: 'yarn add -D wrangler',
    frozen: 'yarn install --frozen-lockfile',
  },
  {
    name: 'bun',
    locks: ['bun.lock', 'bun.lockb'],
    add: 'bun add -d wrangler',
    frozen: 'bun install --frozen-lockfile',
  },
]

// Workspace data only selects a fixed command. Never interpolate a dependency spec or a script.
async function guidance(root: string, files: Files) {
  const manifest = join(root, 'package.json')
  const pkg = (await present(manifest))
    ? JSON.parse(await files.readBoundedUtf8(manifest, manifestLimit))
    : {}
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw Error()
  const declared = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ].some((key) => Object.hasOwn(pkg[key] ?? {}, 'wrangler'))
  const hint = pkg.packageManager
  const match =
    typeof hint === 'string' ? /^(npm|pnpm|yarn|bun)(?:@(\d+)[\w.+-]*)?$/.exec(hint) : null
  if (hint !== undefined && !match) throw Error()
  const locked = new Set<(typeof managers)[number]>()
  for (const manager of managers) {
    for (const lock of manager.locks) if (await present(join(root, lock))) locked.add(manager)
  }
  const [lock] = locked
  if (locked.size > 1 || (match && lock && match[1] !== lock.name)) throw Error()
  const manager = lock ?? managers.find((m) => m.name === match?.[1]) ?? managers[0]
  const frozen =
    manager.name === 'yarn' && Number(match?.[2]) >= 2 ? 'yarn install --immutable' : manager.frozen
  const installCommand = !declared ? manager.add : lock ? frozen : manager.name + ' install'
  return {
    declared,
    installCommand,
    note: installCommand === 'npm ci' ? 'npm ci 会按锁文件重建 node_modules。' : '',
  }
}

// npm creates a symlink; pnpm commonly creates a shell shim. Check every launch branch
// statically. Running the shim here would execute arbitrary workspace code on opening settings.
async function localVersion(pkg: string, path: string, files: Files) {
  const manifest = await files.resolveLocalFile(join(pkg, 'package.json'))
  const version = packageVersion(await files.readBoundedUtf8(manifest, manifestLimit))
  const entry = await files.resolveLocalFile(join(pkg, 'bin/wrangler.js'))
  if (entry !== join(dirname(manifest), 'bin/wrangler.js')) throw Error()
  const target = await files.resolveLocalFile(path)
  await access(target, constants.X_OK)
  if (target === entry) return version
  if ((await lstat(path)).isSymbolicLink()) throw Error()
  const shim = await files.readBoundedUtf8(path, 64 * 1024)
  const lines = shim.split(/\r?\n/).map((line) => line.trim())
  const windows = path.endsWith('.cmd')
  const calls = lines.filter((line) => (windows ? /%\*/.test(line) : /^exec\s/.test(line)))
  const invocation = windows
    ? /"(?:%dp0%|%~dp0)[\\/]?([^"%]+)"\s+%\*$/i
    : /^exec\s+(?:node|"\$basedir\/node")\s+"\$basedir\/([^"$\x60\\]+)"\s+"\$@"$/
  if (!calls.length || calls.length > 2) throw Error()
  for (const call of calls) {
    const relative = invocation.exec(call)?.[1]
    if (!relative || (await files.resolveLocalFile(join(dirname(target), relative))) !== entry)
      throw Error()
  }
  return version
}

async function globalCopy(candidates: AsyncIterable<string>): Promise<ExternalToolProbeResult> {
  let unverified: string | undefined
  for await (const path of candidates) {
    if (!isAbsolute(path) || /[/\\]node_modules[/\\]\.bin[/\\]/.test(path)) continue
    try {
      const entry = await realpath(path)
      const pkg = dirname(dirname(entry))
      if (
        basename(pkg) !== 'wrangler' ||
        entry !== join(pkg, 'bin/wrangler.js') ||
        !(await stat(entry)).isFile()
      )
        throw Error()
      const manifest = join(pkg, 'package.json')
      const { buffer } = await readAuthorizedFile(
        async (target) => {
          if ((await realpath(target)) !== manifest) throw Error()
          return manifest
        },
        manifest,
        manifestLimit,
      )
      return {
        state: 'ready',
        path,
        version: packageVersion(buffer.toString('utf8')),
        detail: '本机 PATH 中的版本。项目依赖需单独安装。',
      }
    } catch {
      unverified ??= path
    }
  }
  return unverified
    ? { state: 'unusable', path: unverified, detail: '找到本机命令，但未能核实 Wrangler 安装包。' }
    : { state: 'missing', detail: '未检测到 Wrangler。可在本地项目中安装后重新检测。' }
}

export async function probeWrangler(
  root: string | null,
  files: Files,
  candidates: AsyncIterable<string>,
): Promise<ExternalToolProbeResult> {
  if (!root) return globalCopy(candidates)
  const project = await guidance(root, files).catch(() => null)
  const modules = join(root, 'node_modules')
  const pkg = join(modules, 'wrangler')
  const path = join(modules, '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
  let result: ExternalToolProbeResult
  try {
    if ((await present(pkg)) || (await present(path))) {
      const version = await localVersion(pkg, path, files)
      result = {
        state: 'ready',
        path,
        version,
        detail: '当前项目已安装。仅检查安装文件，未执行命令或验证登录。',
      }
    } else if (project?.declared) {
      result = { state: 'missing', detail: '项目已声明 Wrangler，请按项目依赖安装。' }
    } else if (!project) {
      result = { state: 'missing', detail: '当前项目未检出 Wrangler。' }
    } else {
      result = await globalCopy(candidates)
    }
  } catch {
    result = {
      state: 'unusable',
      path: pkg,
      detail: '项目中的 Wrangler 安装不完整或启动器不匹配，请重新安装。',
    }
  }
  const note = project?.note ?? '请核对项目的 package.json 和锁文件，暂不提供安装命令。'
  return { ...result, installCommand: project?.installCommand, detail: result.detail + note }
}
