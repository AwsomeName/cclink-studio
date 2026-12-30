import { execFile } from 'node:child_process'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import { applyGitProxy } from './git-proxy'
import { GitBackupError } from './git-backup-error'

export interface GitAuthentication {
  username: string
  token: string
  githubUrl?: string
  assertCurrent?: (args: string[]) => void
}

export interface GitCommandResult {
  stdout: string
  stderr: string
}

interface GitExecutorOptions {
  signal?: AbortSignal
  ghHelper?: string
  useGlobalProxy?: boolean
  indexFile?: string
  isolatedConfig?: boolean
  gitPath?: string
  timeoutMs?: number
  askPassDirectory?: string
}

interface ExecFileError extends Error {
  code?: string | number
  killed?: boolean
  signal?: string | null
  stdout?: string | Buffer
  stderr?: string | Buffer
}

export class GitExecutor {
  private readonly indexFile?: string
  private readonly gitPath: string
  private readonly timeoutMs: number
  private readonly askPassDirectory: string
  private readonly isolatedConfig: boolean
  private askPassPath: string | null = null

  constructor(private readonly options: GitExecutorOptions = {}) {
    this.indexFile = options.indexFile
    this.isolatedConfig = options.isolatedConfig ?? false
    this.gitPath = options.gitPath ?? 'git'
    this.timeoutMs = options.timeoutMs ?? 120_000
    this.askPassDirectory = options.askPassDirectory ?? join(app.getPath('userData'), 'git-backup')
  }

  async detect(): Promise<{ available: boolean; version: string | null }> {
    try {
      const result = await this.execute(['--version'], process.cwd(), undefined, 10_000)
      return { available: true, version: result.stdout.trim() || null }
    } catch (error: unknown) {
      if (error instanceof GitBackupError && error.code === 'GIT_NOT_FOUND') {
        return { available: false, version: null }
      }
      return { available: false, version: null }
    }
  }

  async run(
    cwd: string,
    args: string[],
    authentication?: GitAuthentication,
    timeoutMs = this.timeoutMs,
  ): Promise<GitCommandResult> {
    return this.execute(args, cwd, authentication, timeoutMs)
  }

  // Blob contents are private scanner input. Never attach them to a command error.
  async readPolicyBlob(cwd: string, spec: string, timeoutMs = this.timeoutMs): Promise<string> {
    const result = await this.execute(
      ['--no-replace-objects', 'cat-file', 'blob', spec],
      cwd,
      undefined,
      timeoutMs,
      true,
    )
    return result.stdout
  }

  async readPolicyBytes(cwd: string, spec: string, timeoutMs = this.timeoutMs): Promise<Buffer> {
    let bytes: Buffer | undefined
    await this.execute(
      ['--no-replace-objects', 'cat-file', 'blob', spec],
      cwd,
      undefined,
      timeoutMs,
      (data) => {
        bytes = data
      },
    )
    if (!bytes) throw Error('Git 文件读取失败')
    return bytes
  }

  private async execute(
    args: string[],
    cwd: string,
    authentication?: GitAuthentication,
    timeoutMs = this.timeoutMs,
    policyBlob: boolean | ((bytes: Buffer) => void) = false,
  ): Promise<GitCommandResult> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
      LANG: 'C',
    }
    // Explicit authentication settings must take precedence over inherited Git and SSH settings.
    for (const key of Object.keys(env))
      if (
        key.startsWith('GIT_') ||
        key.startsWith('CCLINK_GIT_') ||
        key === 'SSH_ASKPASS' ||
        /^(GH|GITHUB)_(TOKEN|ENTERPRISE_TOKEN|DEBUG|HOST)$/.test(key)
      )
        delete env[key]
    env.GIT_NO_REPLACE_OBJECTS = '1'
    // A background status refresh must not compete with a foreground merge for index.lock.
    if (args[0] === 'status') env.GIT_OPTIONAL_LOCKS = '0'
    if (this.indexFile) env.GIT_INDEX_FILE = this.indexFile
    env.GIT_TERMINAL_PROMPT = '0'
    env.GIT_ASKPASS = process.platform === 'win32' ? 'cmd /c exit 1' : '/usr/bin/false'
    env.SSH_ASKPASS_REQUIRE = 'never'
    if (this.isolatedConfig) {
      env.GIT_CONFIG_NOSYSTEM = '1'
      env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null'
    }
    // The shared transfer runner also executes local commands and scans. Do not pass
    // a token to those processes, even if the enclosing operation is authenticated.
    let first = 0
    while (args[first]?.startsWith('-') && args[first] !== '--')
      first += ['-c', '-C'].includes(args[first]) ? 2 : 1
    const network = ['clone', 'fetch', 'push', 'ls-remote', 'pull'].includes(args[first])
    if (network && this.isolatedConfig && this.options.useGlobalProxy) {
      const readEnv = { ...env }
      delete readEnv.GIT_CONFIG_GLOBAL
      await applyGitProxy(
        env,
        (args) =>
          new Promise<string>((resolve, reject) => {
            execFile(
              this.gitPath,
              args,
              { cwd, env: readEnv, signal: this.options.signal, timeout: 10000, windowsHide: true },
              (error, stdout) => (error ? reject(error) : resolve(stdout)),
            )
          }),
      )
      this.options.signal?.throwIfAborted()
    }
    const authenticated = network && authentication
    const helper = network && !authenticated && this.isolatedConfig && this.options.ghHelper
    if (helper) {
      if (
        !isAbsolute(helper) ||
        !/^[\w /.:\\-]+$/.test(helper) ||
        !args.some((a) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/.test(a))
      )
        throw Error('GitHub 认证目标无效')
      env.GH_PROMPT_DISABLED = '1'
      env.GH_NO_UPDATE_NOTIFIER = '1'
    }
    if (authenticated) {
      env.GIT_ASKPASS = await this.ensureAskPass()
      env.CCLINK_GIT_USERNAME = authenticated.username
      env.CCLINK_GIT_TOKEN = authenticated.token
    }

    return new Promise((resolve, reject) => {
      // The askpass preparation above can yield even when the helper already exists.
      authentication?.assertCurrent?.(args)
      execFile(
        this.gitPath,
        [
          '-c',
          'credential.helper=',
          ...(helper
            ? [
                '-c',
                "credential.https://github.com.helper=!'" +
                  helper.replaceAll('\\', '/') +
                  "' auth git-credential",
                '-c',
                'http.followRedirects=false',
              ]
            : []),
          ...(authenticated || this.isolatedConfig
            ? ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null')]
            : []),
          ...(authenticated && authenticated.githubUrl ? ['-c', 'http.followRedirects=false'] : []),
          '-c',
          'core.sshCommand=ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentityAgent=none -o AddKeysToAgent=no -o IgnoreUnknown=UseKeychain -o UseKeychain=no',
          ...args,
        ],
        {
          cwd,
          env,
          encoding: 'buffer',
          timeout: timeoutMs,
          signal: this.options.signal,
          maxBuffer: (this.isolatedConfig ? 32 : 4) * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const sanitizedStdout = policyBlob
            ? ''
            : sanitizeOutput(String(stdout ?? ''), authentication)
          const sanitizedStderr = sanitizeOutput(String(stderr ?? ''), authentication)
          if (!error) {
            try {
              if (typeof policyBlob === 'function') {
                policyBlob(stdout)
                resolve({ stdout: '', stderr: sanitizedStderr })
                return
              }
              const contents = policyBlob
                ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
                : sanitizedStdout
              resolve({ stdout: contents, stderr: sanitizedStderr })
            } catch {
              reject(new GitBackupError('GIT_COMMAND_FAILED', 'Git 文件不是有效的 UTF-8 文本'))
            }
            return
          }

          const execError = error as ExecFileError
          if (execError.code === 'ENOENT') {
            reject(new GitBackupError('GIT_NOT_FOUND', '未检测到 Git，请先安装 Git'))
            return
          }
          // A silent failure still says how Git ended; the command line itself adds nothing.
          const detail = (
            sanitizedStderr ||
            sanitizedStdout ||
            `Git 没有输出（退出码 ${execError.code ?? '未知'}${execError.signal ? `，信号 ${execError.signal}` : ''}）`
          ).trim()
          reject(
            new GitBackupError(
              classifyGitFailure(detail),
              describeGitFailure(detail, execError.killed === true),
              { exitCode: execError.code, stderr: detail.slice(0, 4000) },
            ),
          )
        },
      )
    })
  }

  private async ensureAskPass(): Promise<string> {
    if (this.askPassPath) return this.askPassPath
    await mkdir(this.askPassDirectory, { recursive: true })
    if (process.platform === 'win32') {
      const filePath = join(this.askPassDirectory, 'askpass.cmd')
      const script = [
        '@echo off',
        'echo %1 | findstr /I "username" >nul',
        'if %errorlevel%==0 (echo %CCLINK_GIT_USERNAME%) else (echo %CCLINK_GIT_TOKEN%)',
      ].join('\r\n')
      await writeFile(filePath, script, { encoding: 'utf-8', mode: 0o700 })
      this.askPassPath = filePath
      return filePath
    }

    const filePath = join(this.askPassDirectory, 'askpass.sh')
    const script = [
      '#!/bin/sh',
      'case "$1" in',
      '  *[Uu]sername*) printf "%s\\n" "$CCLINK_GIT_USERNAME" ;;',
      '  *) printf "%s\\n" "$CCLINK_GIT_TOKEN" ;;',
      'esac',
    ].join('\n')
    await writeFile(filePath, script, { encoding: 'utf-8', mode: 0o700 })
    await chmod(filePath, 0o700)
    this.askPassPath = filePath
    return filePath
  }
}

function sanitizeOutput(value: string, authentication?: GitAuthentication): string {
  let output = value
  if (authentication?.token) output = output.split(authentication.token).join('[REDACTED]')
  return output.replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/?#]+@/gi, '$1[REDACTED]@')
}

function classifyGitFailure(
  detail: string,
): 'AUTHENTICATION_FAILED' | 'REMOTE_CONFLICT' | 'NETWORK_ERROR' | 'GIT_COMMAND_FAILED' {
  if (/authentication failed|could not read username|permission denied|403|401/i.test(detail)) {
    return 'AUTHENTICATION_FAILED'
  }
  if (/non-fast-forward|fetch first|refusing to merge|remote contains work/i.test(detail)) {
    return 'REMOTE_CONFLICT'
  }
  if (
    /could not resolve host|failed to connect|network is unreachable|connection timed out/i.test(
      detail,
    )
  ) {
    return 'NETWORK_ERROR'
  }
  return 'GIT_COMMAND_FAILED'
}

function describeGitFailure(detail: string, timedOut: boolean): string {
  if (timedOut) return 'Git 操作超时，请检查网络后重试'
  if (/authentication failed|could not read username|permission denied|403|401/i.test(detail)) {
    return 'Git 认证失败，请检查账号、Token 或 SSH 权限'
  }
  if (/non-fast-forward|fetch first|remote contains work/i.test(detail)) {
    return '远程仓库包含不同历史，已停止备份且不会覆盖远程内容'
  }
  if (
    /could not resolve host|failed to connect|network is unreachable|connection timed out/i.test(
      detail,
    )
  ) {
    return '无法连接远程仓库，请检查网络后重试'
  }
  return detail ? `Git 操作失败：${detail.slice(0, 300)}` : 'Git 操作失败'
}
