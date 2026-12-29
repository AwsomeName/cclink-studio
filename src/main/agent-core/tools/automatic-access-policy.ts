import { stat } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
import { machineEntryProtected } from '../../fs/machine-access'
import { containsCredentials } from './ai-review'
import { targetPaths } from './tool-target-paths'
import { commandSegments } from './delete-kill-policy'
import type { MachineAccessGrant } from './types'

type Risk = { decision: 'deny' | 'manual' | 'review'; reason: string }
const review = (reason: string): Risk => ({ decision: 'review', reason })
const manual = (reason: string): Risk => ({ decision: 'manual', reason })
const deny = (reason: string): Risk => ({ decision: 'deny', reason })
const sensitive =
  /(?:^|[\s/'"=@])(?:\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env(?:\.[\w.-]+)?|id_rsa|id_ed25519|credentials\.json|auth\.json)(?:$|[\s/'";&|])/i
const transport =
  /(?:^|[\s/|;()])(?:curl|wget|scp|sftp|rsync|nc|ssh|fetch|requests|upload|push)\b|https?:\/\//i
const reads = new Set([
  'pwd',
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'stat',
  'file',
  'which',
  'type',
  'echo',
  'printf',
  'realpath',
  'dirname',
  'basename',
  'tree',
  'du',
  'diff',
  'sort',
  'cut',
  'tr',
  'uname',
  'date',
  'true',
  'false',
  'test',
  'cd',
])
const packages = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3'])
const gitReads = new Set([
  'status',
  'log',
  'show',
  'diff',
  'rev-parse',
  'ls-files',
  'ls-remote',
  'branch',
  'remote',
  'blame',
  'describe',
  'rev-list',
  'show-ref',
  'fetch',
  'version',
])
function outside(root: string, path: string) {
  const rel = relative(root, path)
  return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)
}

// Explicit operations only. Lifecycle hooks and code hidden inside a program cannot be
// inferred from argv. Unknown programs require review, never blanket human approval.
function shellRisk(
  command: string,
  root: string,
  cwd: string,
  grant: MachineAccessGrant,
  depth = 0,
): Risk | undefined {
  if (!command.trim() || command.length > 20000 || depth > 4)
    return deny('命令不完整或嵌套过深，无法核对实际操作')
  if (containsCredentials(command) || (sensitive.test(command) && transport.test(command)))
    return deny('命令包含凭证或可能外发敏感文件，未执行')
  if (grant.protectedRoots.some((p) => command.includes(p)))
    return deny('不能直接操作 Studio 数据目录')
  if (
    /\b(?:curl|wget)\b[^;\n]*\|\s*(?:(?:sudo|env)\s+)*(?:\S*\/)?(?:[bz]?sh|bash|python\d*|node|ruby)\b/i.test(
      command,
    )
  )
    return manual('下载的内容将直接作为程序执行')
  let result: Risk | undefined
  if (sensitive.test(command)) result = review('访问敏感文件，核对任务授权')
  if (/\$\(|`|(?:^|[^>])>(?![>&])|>>|\$\{/.test(command))
    result = review('命令包含动态参数或文件重定向')
  for (const tokens of commandSegments(command)) {
    const [program = '', ...args] = tokens
    const exe = basename(program)
    const joined = [program, ...args].join(' ')
    if (sensitive.test(joined) && transport.test(joined)) return deny('疑似外发敏感文件，未执行')
    if (['sudo', 'doas', 'su', 'shutdown', 'reboot', 'mkfs', 'diskutil'].includes(exe))
      return manual('操作可能提权或影响整台电脑')
    if (exe === 'git') {
      const push = args.indexOf('push')
      if (push !== -1) {
        if (
          args
            .slice(push + 1)
            .some((a) =>
              /^--(?:force(?:-with-lease|-if-includes)?|mirror|delete)(?:=|$)|^-[a-zA-Z]*[fd]|^[+:]/.test(
                a,
              ),
            )
        )
          return manual('可能强制覆盖或删除远端分支')
        result = review('推送本地提交到远端，请核对仓库、分支和提交范围')
      }
      if (/\b(?:reset\b.*--hard|clean\b.*\s-\w*f|branch\b.*\s-D)\b/.test(joined))
        return manual('可能批量删除或丢弃无法恢复的改动')
    }
    const removes = ['rm', 'rmdir', 'unlink', 'shred', 'trash']
    if (
      (removes.includes(exe) &&
        (args.some((a) => /^(?:-[a-zA-Z]*[rR]|--recursive)|[*?]/.test(a)) ||
          args.filter((a) => !a.startsWith('-')).length > 1)) ||
      (exe === 'find' && args.includes('-delete')) ||
      (['find', 'xargs'].includes(exe) && args.some((a) => removes.includes(basename(a))))
    )
      return manual('可能批量删除或丢弃无法恢复的改动')
    if (['sh', 'zsh', 'bash', 'dash', 'ksh', 'fish'].includes(exe)) {
      const flag = args.findIndex((a) => /^-[a-z]*c$/.test(a))
      if (flag >= 0 && args[flag + 1]) {
        const inner = shellRisk(args[flag + 1], root, cwd, grant, depth + 1)
        if (inner && inner.decision !== 'review') return inner
        result = inner ?? result
        continue
      }
    }
    if (
      program.includes('/') &&
      !/^\/(?:usr\/(?:local\/)?bin|bin|opt\/homebrew\/bin)\/[^/]+$/.test(program)
    ) {
      result ??= review('核对自定义程序的来源和用途')
      continue
    }
    if (exe === 'cd' && args[0]) cwd = resolve(cwd, args[0])
    if (reads.has(exe) && !args.some((a) => /^(?:--pre|--output|-o$)/.test(a))) continue
    if (exe === 'git') {
      if (
        args.some((a) => /^--(?:output|upload-pack|exec-path|ext-diff|textconv)(?:=|$)/.test(a))
      ) {
        result ??= review('Git 命令可能写入指定文件或执行外部程序')
        continue
      }
      const parts = [...args]
      while (parts[0] === '-C' && parts.length > 1) parts.splice(0, 2)
      const sub = parts[0]
      if (
        sub === 'fetch' ||
        (gitReads.has(sub) && !['remote', 'branch'].includes(sub)) ||
        (['remote', 'branch'].includes(sub) && parts.slice(1).every((a) => a.startsWith('-')))
      )
        continue
    }
    const external =
      outside(root, cwd) ||
      args.some(
        (a) =>
          a.startsWith('~/') ||
          ((isAbsolute(a) || a.startsWith('../')) && outside(root, resolve(cwd, a))),
      )
    if (external) {
      result ??= review('命令可能修改当前项目之外的内容')
      continue
    }
    if (
      packages.has(exe) &&
      ['ci', 'install', 'i', 'test', 'build', 'lint', 'typecheck', '--version', '-v'].includes(
        args[0],
      ) &&
      !args.some((a) => /^(?:--global|-g|--prefix|--user|--target|--registry)(?:=|$)/.test(a))
    )
      continue
    if (
      packages.has(exe) &&
      args[0] === 'run' &&
      ['test', 'build', 'lint', 'typecheck'].includes(args[1])
    )
      continue
    if (
      ['jest', 'vitest', 'pytest', 'tsc'].includes(exe) ||
      (['node', 'python', 'python3'].includes(exe) &&
        args.length === 1 &&
        ['-v', '--version'].includes(args[0]))
    )
      continue
    result ??= review('核对命令、脚本或外发操作与当前任务的关系')
  }
  return result
}

export async function automaticAccessRisk(
  name: string,
  params: Record<string, unknown>,
  root: string,
  grant: MachineAccessGrant,
  fileTargets?: readonly string[],
): Promise<Risk | undefined> {
  try {
    if (name === 'Bash' || name === 'workspace_command') {
      if (typeof params.command !== 'string') return deny('缺少命令内容')
      const cwd = params.cwd ?? params.workdir ?? root
      if (typeof cwd !== 'string') return deny('无法核对工作目录')
      return shellRisk(params.command, root, resolve(root, cwd), grant)
    }
    const tool = name.replace(/^mcp__cclink_studio__/, '')
    if (
      /^(?:WebFetch|WebSearch|browser_)/.test(tool) &&
      containsCredentials(JSON.stringify(params))
    )
      return deny('请求含凭证，禁止外发')
    const reading = tool === 'Read' || tool === 'editor_read'
    const paths =
      fileTargets ??
      (reading
        ? [params.file_path, params.filePath, params.path].filter(
            (p): p is string => typeof p === 'string',
          )
        : targetPaths(tool, params))
    if (!paths.length) return
    const base = await resolveProjectedSymlinkTarget(root)
    let risk: Risk | undefined
    for (const path of paths) {
      const target = await resolveProjectedSymlinkTarget(resolve(root, path))
      if (machineEntryProtected(grant, target)) return deny('禁止访问 Studio 自己的数据目录')
      if (reading) {
        if (sensitive.test(target)) risk = review('读取敏感文件，核对任务授权')
        continue
      }
      if (sensitive.test(target)) risk = manual('写入敏感配置文件')
      else if (outside(base, target)) risk ??= review('修改当前项目以外的文件')
      else if (tool === 'Write' || tool === 'editor_write') {
        try {
          if ((await stat(target)).isFile()) risk ??= review('覆盖现有文件')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    }
    if (tool === 'Codex 文件修改' && Array.isArray(params.changes)) {
      const deletions = params.changes.filter((c) => c?.kind?.type === 'delete').length
      if (deletions > 1) return manual('补丁将删除多个文件')
      if (deletions) risk ??= review('补丁将删除文件')
    }
    return risk
  } catch {
    return deny('无法核对全机操作的真实路径或命令')
  }
}
