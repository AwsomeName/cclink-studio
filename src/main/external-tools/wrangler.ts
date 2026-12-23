import { constants } from 'node:fs'
import { access, lstat, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { satisfies, valid } from 'semver'
import { readAuthorizedFile } from '../fs/authorized-file'
import type { FileService } from '../fs/file-service'
import type { ExternalToolProbeResult } from './external-tool-service'
import { shimTargets } from './wrangler-shim'

const manifestLimit = 128 * 1024
type Files = Pick<FileService, 'readBoundedUtf8' | 'resolveLocalFile'>

// The project, file: sources and PATH copies share one package check. Keep the
// workspace's FileService boundary and pin both reads to their canonical paths.
async function inspectPackage(manifest: string, files?: Files) {
  async function read(path: string, limit: number) {
    const { buffer } = await readAuthorizedFile(
      async (target) => {
        const actual = files ? await files.resolveLocalFile(target) : await realpath(target)
        if (actual !== path) throw Error('Unexpected Wrangler file')
        return path
      },
      path,
      limit,
    )
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  }
  const { name, version, bin } = JSON.parse(await read(manifest, manifestLimit))
  if (
    name !== 'wrangler' ||
    typeof version !== 'string' ||
    !valid(version) ||
    !['bin/wrangler.js', './bin/wrangler.js'].includes(bin?.wrangler)
  )
    throw Error('Invalid Wrangler package')
  const entry = join(dirname(manifest), 'bin/wrangler.js')
  const script = await read(entry, 512 * 1024)
  const newline = script.indexOf('\n')
  if (
    newline < 0 ||
    script.includes('\0') ||
    !/^#![ \t]*(?:\/usr\/bin\/env[ \t]+node|\/(?:[^/\s]+\/)*node)$/.test(
      script.slice(0, newline),
    ) ||
    !script.slice(newline + 1).trim()
  )
    throw Error('Invalid Wrangler entry')
  return { manifest, version, entry, script }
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

async function projectInfo(root: string, files: Files) {
  const manifest = join(root, 'package.json')
  const pkg = (await present(manifest))
    ? JSON.parse(await files.readBoundedUtf8(manifest, manifestLimit))
    : {}
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw Error()
  const manager = await projectManager(root, pkg.packageManager).catch(() => null)
  // A peer range describes consumers. It only determines this project's
  // installation when the project has no direct dependency on Wrangler.
  const fields =
    manager?.name === 'npm'
      ? ['devDependencies', 'optionalDependencies', 'dependencies', 'peerDependencies']
      : ['optionalDependencies', 'dependencies', 'devDependencies', 'peerDependencies']
  const field = fields.find((key) => Object.hasOwn(pkg[key] ?? {}, 'wrangler'))
  const spec: unknown = field ? pkg[field].wrangler : undefined
  return { spec, installCommand: field ? manager?.restore : manager?.add }
}

// Workspace data only selects a fixed command. Never interpolate a dependency spec or a script.
async function projectManager(root: string, hint: unknown) {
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
  return {
    name: manager.name,
    add: manager.add,
    restore: lock ? frozen : manager.name + ' install',
  }
}

async function matchesProject(
  root: string,
  spec: unknown,
  installed: Awaited<ReturnType<typeof inspectPackage>>,
  files: Files,
) {
  if (spec === undefined) return true
  if (typeof spec !== 'string' || !spec.trim() || spec.length > 1024) return false
  if (!spec.startsWith('link:') && !spec.startsWith('file:'))
    return satisfies(installed.version, spec.replace(/^npm:wrangler@/, ''))
  const source = await files.resolveLocalFile(resolve(root, spec.slice(5), 'package.json'))
  if (source === installed.manifest) return true
  if (spec.startsWith('link:')) return false
  // pnpm may materialize file: in its virtual store instead of linking the directory.
  const original = await inspectPackage(source, files)
  return original.version === installed.version && original.script === installed.script
}

// npm creates a symlink; pnpm commonly creates a shell shim. Check every launch branch
// statically. Running the shim here would execute arbitrary workspace code on opening settings.
async function localPackage(pkg: string, path: string, files: Files) {
  const manifest = await files.resolveLocalFile(join(pkg, 'package.json'))
  const installed = await inspectPackage(manifest, files)
  if ((await files.resolveLocalFile(join(pkg, 'bin/wrangler.js'))) !== installed.entry)
    throw Error()
  const target = await files.resolveLocalFile(path)
  await access(target, constants.X_OK)
  if (target === installed.entry) return installed
  if ((await lstat(path)).isSymbolicLink()) throw Error()
  const shim = await files.readBoundedUtf8(path, 64 * 1024)
  const { targets, localNode } = shimTargets(shim, path.endsWith('.cmd'))
  for (const relative of targets) {
    if ((await files.resolveLocalFile(join(dirname(target), relative))) !== installed.entry)
      throw Error()
  }
  if (localNode) {
    const node = join(dirname(target), localNode)
    // A searchable directory also satisfies sh's -x test, but exec cannot run it.
    const selected = await access(
      node,
      localNode === 'node' ? constants.X_OK : constants.F_OK,
    ).then(
      () => true,
      () => false,
    )
    if (selected) {
      const info = await stat(node)
      if (!info.isFile() || !info.size) throw Error('Invalid local Node executable')
    }
  }
  return installed
}

// Keep the directory of each link visible. realpath(path) alone erases .bin on the last hop.
async function globalEntry(path: string) {
  const projectBin = /[/\\]node_modules[/\\]\.bin(?:[/\\]|$)/i
  for (let hop = 0; hop < 40; hop++) {
    if (projectBin.test(path)) return null
    const parent = await realpath(dirname(path))
    if (projectBin.test(parent)) return null
    const file = join(parent, basename(path))
    if (!(await lstat(file)).isSymbolicLink()) return file
    path = resolve(parent, await readlink(file))
  }
  throw Error('Too many Wrangler symlinks')
}

async function globalCopy(candidates: AsyncIterable<string>): Promise<ExternalToolProbeResult> {
  let unverified: string | undefined
  for await (const path of candidates) {
    if (!isAbsolute(path)) continue
    try {
      const entry = await globalEntry(path)
      if (!entry) continue
      const pkg = dirname(dirname(entry))
      if (basename(pkg) !== 'wrangler' || entry !== join(pkg, 'bin/wrangler.js')) throw Error()
      const { version } = await inspectPackage(join(pkg, 'package.json'))
      return {
        state: 'ready',
        path,
        version,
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
  const project = await projectInfo(root, files).catch(() => null)
  const modules = join(root, 'node_modules')
  const pkg = join(modules, 'wrangler')
  const path = join(modules, '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
  let result: ExternalToolProbeResult
  try {
    if ((await present(pkg)) || (await present(path))) {
      const installed = await localPackage(pkg, path, files)
      const matches =
        project && (await matchesProject(root, project.spec, installed, files).catch(() => false))
      result = {
        state: matches ? 'ready' : 'unusable',
        path,
        version: installed.version,
        detail: matches
          ? '当前项目已安装。仅检查安装文件，未执行命令或验证登录。'
          : '未能确认已安装的 Wrangler 符合项目声明，请核对 package.json 并恢复项目依赖。',
      }
    } else if (project?.spec !== undefined) {
      result = { state: 'missing', detail: '项目已声明 Wrangler，请按项目依赖安装。' }
    } else if (!project?.installCommand) {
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
  const installCommand = project?.installCommand
  const note = !installCommand
    ? '请核对项目的 package.json 和锁文件，暂不提供安装命令。'
    : installCommand === 'npm ci'
      ? 'npm ci 会按锁文件重建 node_modules。'
      : ''
  return { ...result, installCommand, detail: result.detail + note }
}
