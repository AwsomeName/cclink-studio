import { constants } from 'node:fs'
import { access, lstat, readlink, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { satisfies, valid } from 'semver'
import { parse as parseYaml } from 'yaml'
import { inspectAuthorizedFile, readAuthorizedFile } from '../fs/authorized-file'
import type { FileService } from '../fs/file-service'
import type { ExternalToolProbeResult } from './external-tool-service'
import { shimTargets } from './wrangler-shim'

const manifestLimit = 128 * 1024
type Files = Pick<FileService, 'readBoundedUtf8' | 'resolveLocalFile'>
type FindNode = () => Promise<string | null>
class InvalidNode extends Error {}

// Restrict reads to the original canonical file, including during revalidation.
function pin(path: string, files?: Files) {
  return async (target: string) => {
    const actual = files ? await files.resolveLocalFile(target) : await realpath(target)
    if (actual !== path) throw Error('Unexpected Wrangler file')
    return path
  }
}

// Standalone Node embeds its built-ins. A small dynamically linked launcher
// can instead import node::Start from libnode. Never load or run either one.
async function inspectNode(handle: Pick<FileHandle, 'read'>, size: number) {
  const limit = Math.min(size, 128 * 1024 * 1024)
  const buffer = Buffer.alloc(Math.min(limit, 1024 * 1024))
  let builtins = false
  let options = false
  let start = false
  let libnode = false
  let offset = 0
  let carry = 0
  while (offset < limit) {
    const length = Math.min(buffer.length - carry, limit - offset)
    const { bytesRead } = await handle.read(buffer, carry, length, offset)
    if (!bytesRead) break
    const chunk = buffer.subarray(0, carry + bytesRead)
    if (!offset) {
      if (
        size === bytesRead &&
        size <= 1024 &&
        /^#!\/bin\/sh\nexec node "\$@"\n?$/.test(chunk.toString())
      )
        return 'forward'
      if (chunk.length < 64) throw Error()
      const magic = chunk.readUInt32BE(0)
      const native =
        process.platform === 'darwin'
          ? [0xcffaedfe, 0xfeedfacf, 0xcafebabe, 0xcafebabf].includes(magic)
          : process.platform === 'win32'
            ? chunk.readUInt16BE(0) === 0x4d5a
            : magic === 0x7f454c46
      if (!native) throw Error()
    }
    builtins ||= chunk.includes('node:internal/')
    options ||= chunk.includes('NODE_OPTIONS')
    start ||= chunk.includes('_ZN4node5StartEiPPc')
    libnode ||= chunk.includes('libnode.')
    if ((builtins && options) || (start && libnode)) return 'node'
    offset += bytesRead
    // Keep every marker visible across a chunk boundary.
    carry = Math.min(32, chunk.length)
    chunk.copy(buffer, 0, chunk.length - carry)
  }
  throw Error()
}

// A shim can override PATH. Never run the chosen executable to inspect it.
async function checkNode(findNode: FindNode, override?: string, files?: Files): Promise<void> {
  try {
    const onPath = await findNode()
    const path = override ?? onPath
    if (!path || !isAbsolute(path)) throw Error()
    await access(path, constants.X_OK)
    // An absolute shebang must not grant access to an arbitrary file outside
    // the project. Only a runtime independently found on PATH may be external.
    const canonical = await realpath(path)
    const local = override && (!onPath || (await realpath(onPath)) !== canonical)
    if (local && (!files || (await files.resolveLocalFile(path)) !== canonical)) throw Error()
    const { value } = await inspectAuthorizedFile(
      pin(canonical, local ? files : undefined),
      canonical,
      Infinity,
      inspectNode,
    )
    // A local forwarding shim still needs a separate working PATH runtime.
    if (value === 'forward') {
      if (!override) throw Error()
      return await checkNode(findNode)
    }
  } catch {
    throw new InvalidNode('未能核实启动 Wrangler 所需的 Node.js，请检查 Node 安装与 PATH。')
  }
}

// The project, file: sources and PATH copies share one package check. Keep the
// workspace's FileService boundary and pin both reads to their canonical paths.
async function inspectPackage(manifest: string, files?: Files) {
  async function read(path: string, limit: number, prefix?: number) {
    return readAuthorizedFile(pin(path, files), path, limit, prefix)
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const { name, version, bin, main } = JSON.parse(
    decoder.decode((await read(manifest, manifestLimit)).buffer),
  )
  if (
    name !== 'wrangler' ||
    typeof version !== 'string' ||
    !valid(version) ||
    !['bin/wrangler.js', './bin/wrangler.js'].includes(bin?.wrangler)
  )
    throw Error('Invalid Wrangler package')
  const entry = join(dirname(manifest), 'bin/wrangler.js')
  const script = decoder.decode((await read(entry, 512 * 1024)).buffer)
  const header = /^#![ \t]*(?:\/usr\/bin\/env[ \t]+node|(\/(?:[^/\s]+\/)*node))\n/.exec(script)
  if (!header || script.includes('\0') || !script.slice(header[0].length).trim())
    throw Error('Invalid Wrangler entry')
  // Published launchers delegate to this bundle. A local file: package can
  // instead provide a standalone entry. Never resolve arbitrary script text.
  if (
    script.includes('wrangler-dist/cli.js') ||
    main === 'wrangler-dist/cli.js' ||
    main === './wrangler-dist/cli.js'
  ) {
    const { buffer } = await read(join(dirname(manifest), 'wrangler-dist/cli.js'), Infinity, 4096)
    if (!buffer.toString().trim() || buffer.includes(0)) throw Error('Invalid Wrangler CLI')
  }
  return { manifest, version, entry, script, interpreter: header[1] }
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
    locks: ['npm-shrinkwrap.json', 'package-lock.json'],
    add: 'npm install --save-dev wrangler',
    frozen: 'npm ci',
    checkLock: npmLockMatches,
    update: 'npm install',
  },
  {
    name: 'pnpm',
    locks: ['pnpm-lock.yaml'],
    add: 'pnpm add -D wrangler',
    frozen: 'pnpm install --frozen-lockfile',
    checkLock: pnpmLockMatches,
    update: 'pnpm install --no-frozen-lockfile',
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

const dependencyFields = [
  'optionalDependencies',
  'dependencies',
  'devDependencies',
  'peerDependencies',
]
const npmFields = ['devDependencies', 'optionalDependencies', 'dependencies', 'peerDependencies']
type Dependencies = Record<string, Record<string, unknown>>

// Peer ranges describe consumers. Only use them if no direct dependency exists.
function dependencySpec(pkg: Dependencies, manager?: string): unknown {
  const select = (fields: string[]) => {
    const field = fields.find((key) => Object.hasOwn(pkg[key] ?? {}, 'wrangler'))
    return field ? pkg[field].wrangler : undefined
  }
  const spec = select(manager === 'npm' ? npmFields : dependencyFields)
  if (!manager && select(npmFields) !== spec) return null
  return spec
}

function matchesVersion(version: string, spec: string) {
  const range = spec.replace(/^npm:wrangler@/, '').trim()
  return range.length > 0 && range.length <= 1024 && satisfies(version, range)
}

function sameDeclarations(pkg: Dependencies, lockedRoot: Dependencies) {
  for (const field of dependencyFields) {
    const current = pkg[field] ?? {}
    const recorded = lockedRoot[field] ?? {}
    if (
      Object.keys(current).length !== Object.keys(recorded).length ||
      Object.keys(current).some(
        (key) => !Object.hasOwn(recorded, key) || current[key] !== recorded[key],
      )
    )
      return false
  }
  return true
}

function npmLockMatches(text: string, pkg: Dependencies, spec: string, root: string) {
  const lock = JSON.parse(text)
  if (lock?.lockfileVersion === 1) return matchesVersion(lock.dependencies?.wrangler?.version, spec)
  if (![2, 3].includes(lock?.lockfileVersion) || !lock.packages?.['']) throw Error()
  if (!sameDeclarations(pkg, lock.packages[''])) return false
  const installed = lock.packages['node_modules/wrangler']
  if (!installed) return false
  if (spec.startsWith('file:')) {
    const resolved = installed.resolved
    return (
      installed.link === true &&
      typeof resolved === 'string' &&
      resolve(root, spec.slice(5)) === resolve(root, resolved) &&
      !!lock.packages[resolved]?.version
    )
  }
  return matchesVersion(installed.version, spec)
}

function pnpmLockMatches(text: string, pkg: Dependencies, spec: string, root: string) {
  // Only the importer section is needed. Avoid parsing the much larger
  // transitive package and snapshot tables synchronously on the main thread.
  const [header] = text.split(/^(?:packages|snapshots):/m, 1)
  if (header.length > 2 * manifestLimit) throw Error()
  const lock = parseYaml(header, { maxAliasCount: 0, logLevel: 'error' })
  const version = lock?.lockfileVersion
  if (!['9.0', '6.0', 9, 6].includes(version)) throw Error()
  const importer = Number(version) === 6 && !lock.importers ? lock : lock.importers?.['.']
  if (!importer || typeof importer !== 'object' || Array.isArray(importer)) throw Error()

  // pnpm records each name once, including auto-installed peers as dependencies.
  const expected: Dependencies = {}
  const recorded: Dependencies = {}
  const seen = new Set<string>()
  for (const field of dependencyFields) {
    const peer = field === 'peerDependencies'
    if (peer && lock.settings?.autoInstallPeers === false) continue
    const target = peer ? 'dependencies' : field
    const deps = (expected[target] ??= Object.create(null))
    for (const [name, value] of Object.entries(pkg[field] ?? {})) {
      if (seen.has(name)) continue
      seen.add(name)
      if (lock.settings?.excludeLinksFromLockfile && String(value).startsWith('link:')) continue
      deps[name] = value
    }
    if (peer) continue
    recorded[field] = Object.fromEntries(
      Object.entries(importer[field] ?? {}).map(([name, entry]) => {
        if (
          !entry ||
          typeof entry !== 'object' ||
          !('specifier' in entry) ||
          typeof entry.specifier !== 'string' ||
          !('version' in entry) ||
          typeof entry.version !== 'string'
        )
          throw Error()
        return [name, entry.specifier]
      }),
    )
  }
  if (!sameDeclarations(expected, recorded)) return false
  const field = dependencyFields.find((key) => Object.hasOwn(recorded[key] ?? {}, 'wrangler'))
  if (!field) return false
  const locked = importer[field].wrangler.version
  if (typeof locked !== 'string') return false
  if (spec.startsWith('file:') || spec.startsWith('link:'))
    return (
      locked.startsWith(spec.slice(0, 5)) &&
      resolve(root, spec.slice(5)) === resolve(root, locked.slice(5))
    )
  return matchesVersion(locked.split('(', 1)[0], spec)
}

async function projectInfo(root: string, files: Files) {
  const manifest = join(root, 'package.json')
  const pkg = (await present(manifest))
    ? JSON.parse(await files.readBoundedUtf8(manifest, manifestLimit))
    : {}
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw Error()
  const manager = await projectManager(root, pkg.packageManager).catch(() => null)
  const spec = dependencySpec(pkg, manager?.name)
  const installCommand = spec !== undefined ? manager?.restore : manager?.add
  if (spec !== undefined && manager?.lock && manager.checkLock) {
    try {
      if (typeof spec !== 'string') throw Error()
      const text = await files.readBoundedUtf8(manager.lock, 8 * 1024 * 1024)
      if (!manager.checkLock(text, pkg, spec, root))
        return {
          spec,
          installCommand: manager.update,
          note: '项目声明与锁文件不一致，' + manager.update + ' 可能更新锁文件。',
        }
    } catch {
      return { spec, installCommand: undefined }
    }
  }
  return { spec, installCommand }
}

// Workspace data only selects a fixed command. Never interpolate a dependency spec or a script.
async function projectManager(root: string, hint: unknown) {
  const match =
    typeof hint === 'string' ? /^(npm|pnpm|yarn|bun)(?:@(\d+)[\w.+-]*)?$/.exec(hint) : null
  if (hint !== undefined && !match) throw Error()
  const locked = new Map<(typeof managers)[number], string>()
  for (const manager of managers) {
    for (const lock of manager.locks) {
      const path = join(root, lock)
      if (await present(path)) {
        locked.set(manager, path)
        break
      }
    }
  }
  const [detected] = locked.keys()
  if (locked.size > 1 || (match && detected && match[1] !== detected.name))
    return { name: match?.[1], lock: undefined, add: undefined, restore: undefined }
  const manager = detected ?? managers.find((m) => m.name === match?.[1]) ?? managers[0]
  const lock = locked.get(manager)
  const frozen =
    manager.name === 'yarn' && Number(match?.[2]) >= 2 ? 'yarn install --immutable' : manager.frozen
  return {
    ...manager,
    lock,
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
    return matchesVersion(installed.version, spec)
  const source = await files.resolveLocalFile(resolve(root, spec.slice(5), 'package.json'))
  if (source === installed.manifest) return true
  if (spec.startsWith('link:')) return false
  // pnpm may materialize file: in its virtual store instead of linking the directory.
  const original = await inspectPackage(source, files)
  return original.version === installed.version && original.script === installed.script
}

// npm creates a symlink; pnpm commonly creates a shell shim. Check every launch branch
// statically. Running the shim here would execute arbitrary workspace code on opening settings.
async function localPackage(pkg: string, path: string, files: Files, findNode: FindNode) {
  const manifest = await files.resolveLocalFile(join(pkg, 'package.json'))
  const installed = await inspectPackage(manifest, files)
  if ((await files.resolveLocalFile(join(pkg, 'bin/wrangler.js'))) !== installed.entry)
    throw Error()
  const target = await files.resolveLocalFile(path)
  await access(target, constants.X_OK)
  if (target === installed.entry) {
    await checkNode(findNode, installed.interpreter, files)
    return installed
  }
  if ((await lstat(path)).isSymbolicLink()) throw Error()
  const shim = await files.readBoundedUtf8(path, 64 * 1024)
  const { targets, localNode } = shimTargets(shim, path.endsWith('.cmd'))
  for (const relative of targets) {
    if ((await files.resolveLocalFile(join(dirname(target), relative))) !== installed.entry)
      throw Error()
  }
  let override: string | undefined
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
    if (selected) override = node
  }
  await checkNode(findNode, override, files)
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

async function globalCopy(
  candidates: AsyncIterable<string>,
  findNode: FindNode,
): Promise<ExternalToolProbeResult> {
  let unverified: ExternalToolProbeResult | undefined
  for await (const path of candidates) {
    if (!isAbsolute(path)) continue
    try {
      const entry = await globalEntry(path)
      if (!entry) continue
      const pkg = dirname(dirname(entry))
      if (basename(pkg) !== 'wrangler' || entry !== join(pkg, 'bin/wrangler.js')) throw Error()
      const { version, interpreter } = await inspectPackage(join(pkg, 'package.json'))
      await checkNode(findNode, interpreter)
      return {
        state: 'ready',
        path,
        version,
        detail: '本机 PATH 中的版本。项目依赖需单独安装。',
      }
    } catch (error) {
      unverified ??= {
        state: 'unusable',
        path,
        detail:
          error instanceof InvalidNode
            ? error.message
            : '找到本机命令，但未能核实 Wrangler 安装包。',
      }
    }
  }
  return (
    unverified ?? { state: 'missing', detail: '未检测到 Wrangler。可在本地项目中安装后重新检测。' }
  )
}

export async function probeWrangler(
  root: string | null,
  files: Files,
  candidates: AsyncIterable<string>,
  findNode: FindNode,
): Promise<ExternalToolProbeResult> {
  if (!root) return globalCopy(candidates, findNode)
  const project = await projectInfo(root, files).catch(() => null)
  const modules = join(root, 'node_modules')
  const pkg = join(modules, 'wrangler')
  const path = join(modules, '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
  let result: ExternalToolProbeResult
  try {
    if ((await present(pkg)) || (await present(path))) {
      const installed = await localPackage(pkg, path, files, findNode)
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
      result = await globalCopy(candidates, findNode)
    }
  } catch (error) {
    result = {
      state: 'unusable',
      path: pkg,
      detail:
        error instanceof InvalidNode
          ? error.message
          : '项目中的 Wrangler 安装不完整或启动器不匹配，请重新安装。',
    }
  }
  const installCommand = project?.installCommand
  const note = !installCommand
    ? '请核对项目的 package.json 和锁文件，暂不提供安装命令。'
    : installCommand === 'npm ci'
      ? 'npm ci 会按锁文件重建 node_modules。'
      : ''
  return { ...result, installCommand, detail: result.detail + (project?.note ?? note) }
}
