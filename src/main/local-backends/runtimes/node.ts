import { access, lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { satisfies } from 'semver'
import {
  backendDraft,
  portNumber,
  startSpec,
  type BackendDetection,
  type StartSpec,
} from '../../../shared/local-backends'
import { nodeSearchPath } from '../../runtime/node-locator'
import type { LocalRuntimeAdapter } from './types'
import { sanitizeDiagnosticText } from '../../../shared/diagnostics'

export async function inside(root: string, path: string) {
  const file = await realpath(resolve(root, path))
  if (
    (file !== root && !file.startsWith(root + '/')) ||
    relative(root, file).split('/').includes('node_modules')
  )
    throw Error('目录越界')
  return file
}
async function readSource(file: string) {
  const info = await stat(file)
  if (!info.isFile() || info.size > 262144) return
  const handle = await open(file, 'r')
  try {
    const buf = Buffer.alloc(262145)
    const { bytesRead } = await handle.read(buf)
    if (bytesRead === info.size) return buf.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}
async function read(root: string, path: string, exact = false) {
  try {
    const file = await inside(root, path)
    if (exact && file !== resolve(root, path)) return ''
    return (await readSource(file)) ?? ''
  } catch {
    return ''
  }
}
async function readEnvironment(root: string, path: string) {
  let file: string
  try {
    file = await inside(root, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
    // realpath also reports ENOENT for dangling links, including links in parent directories.
    // Only a missing directory entry under a verified project directory means no values.
    const parts = path.split('/')
    if (parts.includes('node_modules')) return
    let parent = await inside(root, '.')
    for (const part of parts) {
      const candidate = join(parent, part)
      try {
        await lstat(candidate)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
        return
      }
      parent = await inside(root, candidate)
    }
    return
  }
  // Disappearance after resolution or a short read is an incomplete launch snapshot.
  return readSource(file)
}
function parseVariables(source: string, values: Map<string, string>) {
  for (const line of source.split('\n')) {
    const match = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/)
    if (match)
      values.set(
        match[1],
        // A trailing comment must not keep the quotes, or log redaction misses the value.
        match[2].match(/^(["'`])(.*?)\1\s*(?:#.*)?$/)?.[2] ??
          match[2].replace(/\s+#.*$/, '').trim(),
      )
  }
}
export async function variables(root: string, files: string[]) {
  const values = new Map<string, string>()
  for (const path of files) parseVariables(await read(root, path), values)
  return values
}
export async function secretValues(root: string, files: string[]) {
  const groups = await Promise.all(
    files.map((path) => readEnvironment(root, path).catch(() => undefined)),
  )
  const secrets = new Set<string>()
  for (const [index, source] of groups.entries()) {
    if (source === undefined) return { failedFile: files[index] }
    const values = new Map<string, string>()
    parseVariables(source, values)
    for (const value of values.values()) secrets.add(value)
  }
  return { secrets: [...secrets].sort((a, b) => b.length - a.length) }
}
const sensitiveFlag =
  /(?:^|\s)--?[\w-]*(?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|cookie)(?:=|\s|$)/i
async function manifest(root: string, cwd: string, exact = false) {
  try {
    return JSON.parse(await read(root, join(cwd, 'package.json'), exact)) ?? {}
  } catch {
    return {}
  }
}
const versions = new Map<string, string>()
export async function nodes(root: string) {
  const paths = [
    ...new Set((await nodeSearchPath(root, {})).split(':').map((p) => join(p, 'node'))),
  ]
  const results = await Promise.all(
    paths.map(async (p) => {
      try {
        const file = await realpath(p)
        if (file.startsWith(root + '/') || basename(file) !== 'node') return
        if (!versions.has(file)) {
          const { stdout } = await promisify(execFile)(file, ['--version'], {
            cwd: '/',
            env: {},
            timeout: 1500,
          })
          if (!/^v\d+\.\d+\.\d+$/.test(stdout.trim())) return
          versions.set(file, stdout.trim())
        }
        return file
      } catch {
        return
      }
    }),
  )
  return results.filter((v): v is string => !!v)
}
function simple(line: string) {
  return /^node +[\w./-]+\.[cm]?js(?: +[\w./=-]+)*$/.test(line)
    ? line.split(/ +/).slice(1)
    : undefined
}
export async function prepare(root: string, id: string, start: StartSpec) {
  const cwd = await inside(root, start.cwd)
  const { script, executable, env } = start
  let args = start.args
  let hooks: string[] = []
  let available = (await nodes(root)).includes(executable)
  let display = [executable, ...args]
  if (script) {
    const { scripts } = await manifest(root, cwd)
    hooks = ['pre' + script.name, script.name, 'post' + script.name].map((k) =>
      typeof scripts?.[k] === 'string' ? scripts[k] : '',
    )
    if (!hooks[1]) available = false
    const direct = !hooks[0] && !hooks[2] && simple(hooks[1])
    if (direct) {
      args = direct
      display = [executable, ...args]
    } else {
      const manager = join(dirname(executable), script.manager)
      const cli = await realpath(manager).catch(() => '')
      if (!cli || cli.startsWith(root + '/')) available = false
      args = [cli, 'run', script.name]
      display = [executable, manager, 'run', script.name]
    }
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([id, root, startSpec.parse(start), hooks]))
    .digest('hex')
  const command =
    [
      ...Object.entries(env).map(([k, v]) => k + '=' + JSON.stringify(v)),
      ...display.map((a) => (/^[\w./:-]+$/.test(a) ? a : JSON.stringify(a))),
    ].join(' ') +
    hooks.map((h, i) => '\n' + ['pre', 'script', 'post'][i] + ' · ' + (h || '—')).join('')
  const safe = command
    .split('\n')
    .map((line) => sanitizeDiagnosticText(line, 65536))
    .join('\n')
  if (sensitiveFlag.test(command) || safe.includes('[REDACTED]') || command.length > 65536)
    throw Error('启动命令含敏感字段或过长，请改用环境文件')
  return { cwd, args, command, fingerprint, available, nodeVersion: versions.get(executable) }
}
export function childEnv(start: StartSpec) {
  const env: Record<string, string> = {}
  for (const k of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR'])
    if (process.env[k]) env[k] = process.env[k]!
  env.PATH = dirname(start.executable) + ':' + (process.env.PATH ?? '/usr/bin:/bin')
  return { ...env, ...start.env }
}
export const nodeAdapter: LocalRuntimeAdapter = {
  runtime: 'node',
  async detect(root, { manifestsOnly = false } = {}) {
    // 公司关联只读取 package.json。构建目录仅核对存在性，不读取内容。
    const frontendBuild =
      manifestsOnly &&
      (await inside(root, 'frontend/dist')
        .then(
          async (path) => path === join(root, 'frontend/dist') && (await stat(path)).isDirectory(),
        )
        .catch(() => false))
    const binaries = await nodes(root)
    const results: BackendDetection[] = []
    let count = 0
    for (const cwd of [
      '.',
      ...(await readdir(root, { withFileTypes: true }))
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
        .map((e) => e.name),
    ]) {
      if (manifestsOnly && /^(data|storage|db)$/i.test(cwd)) continue
      const pkg = await manifest(root, cwd, manifestsOnly)
      if (!pkg.scripts) continue
      if (++count > 20) break
      const range =
        (!manifestsOnly && (await read(root, join(cwd, '.nvmrc'))).trim()) ||
        pkg.engines?.node ||
        '*'
      const executable = binaries.find((p) => satisfies(versions.get(p)!, String(range)))
      const exists = async (file: string) =>
        inside(root, join(cwd, file))
          .then((f) => access(f))
          .then(
            () => true,
            () => false,
          )
      const manager = (await exists('pnpm-lock.yaml'))
        ? 'pnpm'
        : (await exists('yarn.lock'))
          ? 'yarn'
          : 'npm'
      const envFiles: string[] = [],
        dataDirs: string[] = [],
        ports = new Set<number>(),
        keys = new Set<string>()
      const sources = [
        '目录 · ' + cwd + '（确定）',
        executable ? 'Node ' + versions.get(executable) + '（确定）' : '缺少匹配 Node ' + range,
        '打开项目时默认不自动启动',
      ]
      if (!manifestsOnly)
        for (const f of ['data', 'storage', 'db']) if (await exists(f)) dataDirs.push(join(cwd, f))
      for (const file of manifestsOnly ? [] : ['.env', '.env.example']) {
        const path = join(cwd, file)
        if (!(await exists(file))) continue
        const vars = await variables(root, [path])
        envFiles.push(path)
        for (const k of vars.keys()) keys.add(k)
        const port = Number(vars.get('PORT'))
        if (portNumber.safeParse(port).success) ports.add(port)
        sources.push(
          file +
            ' · ' +
            ((await stat(await inside(root, path))).mode & 0o777).toString(8) +
            (ports.has(port) ? ' · PORT ' + port + '（确定）' : ''),
        )
      }
      for (const name of ['start', 'serve', 'dev']) {
        const line = pkg.scripts[name]
        if (
          typeof line !== 'string' ||
          !line ||
          sensitiveFlag.test(line) ||
          sanitizeDiagnosticText(line, 65536).includes('[REDACTED]')
        )
          continue
        const args = simple(line) ?? []
        const candidates = new Set(ports)
        const hints = [...sources, 'package.json · scripts.' + name + '（确定）']
        const entry = args[0] ?? line.match(/\bnode\s+([\w./-]+\.\w+)/)?.[1]
        if (entry && !manifestsOnly) {
          const source = await read(root, join(cwd, entry))
          for (const m of source.matchAll(/\blisten\s*\(\s*(\d+)\b/g))
            if (portNumber.safeParse(+m[1]).success) {
              candidates.add(+m[1])
              hints.push(entry + ' · listen ' + m[1] + '（推测）')
            }
        }
        const vite = /^vite(?:\s|$)/.test(line.trim())
        const production = args.includes('--production')
        if (production) hints.push('依据 --production 建议标记为生产环境')
        const draft = backendDraft.safeParse({
          name: pkg.name || basename(resolve(root, cwd)),
          environment: production ? 'production' : 'staging',
          runtime: 'node',
          runMode: 'project',
          start: {
            executable: executable ?? '/missing/node',
            args,
            cwd,
            script: { manager, name },
            env: {},
          },
          port: [...candidates][0],
          open: { mode: manifestsOnly && vite ? 'normal' : 'isolated', path: '/' },
          envFiles,
          dataDirs,
        })
        if (draft.success)
          results.push({
            draft: draft.data,
            kind: vite ? 'frontend' : entry ? 'backend' : undefined,
            frontendBuild: frontendBuild && cwd === '.' && !!entry,
            sources: hints,
            ports: [...candidates],
            keys: [...keys],
          })
      }
    }
    return results
  },
}
