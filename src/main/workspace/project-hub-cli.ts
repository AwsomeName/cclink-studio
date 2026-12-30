import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { HubOverview } from '../../shared/project-hub'
import { HubReadError, readGithubBoard, type HubTransport } from './project-hub-github'

const loginHelp = '请先用 gh auth login 登录 github.com，或在 Studio 设置中配置 GitHub 连接。'

// Finder does not inherit the interactive shell PATH. Never search a project directory.
export async function installedGh(): Promise<string> {
  const candidates =
    process.platform === 'win32'
      ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe')]
      : [
          '/opt/homebrew/bin/gh',
          '/usr/local/bin/gh',
          '/usr/bin/gh',
          '/opt/local/bin/gh',
          '/snap/bin/gh',
        ]
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK)
      return path
    } catch {
      /* try the next system installation */
    }
  }
  throw new HubReadError(
    '未找到 GitHub CLI。请安装 gh 并登录，或在 Studio 设置中配置 GitHub 连接。',
  )
}

export function cliEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
  }
  // Use the CLI's active login, never an ambient CI token, debug logging or pager.
  for (const key of [
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'GH_CONFIG_DIR',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'no_proxy',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'TMPDIR',
    'TEMP',
    'TMP',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function requestOnce(
  executable: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  path: string,
  query?: string,
): Promise<unknown> {
  const args = ['api', '--hostname', 'github.com', path]
  if (path === 'user') args.push('--jq', '{login}')
  if (query) args.push('-f', 'query=' + query)
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        cwd: dirname(executable),
        env,
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
        signal,
        timeout: 18000,
        maxBuffer: 48 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        // gh exits 1 for partial GraphQL errors. Keep successful sibling repositories.
        if (!error || (error.code === 1 && query)) {
          try {
            const parsed: unknown = JSON.parse(stdout)
            if (
              !error ||
              z
                .object({ data: z.object({}), errors: z.array(z.unknown()).min(1) })
                .safeParse(parsed).success
            ) {
              resolve(parsed)
              return
            }
          } catch {
            /* never send raw CLI output or command details over IPC */
          }
        }
        const stage =
          path === 'user'
            ? '账号'
            : !query
              ? '目录'
              : query.includes('object(oid:')
                ? '资料'
                : '提交'
        const status =
          stderr.match(/HTTP [0-9]{3}/)?.[0] ?? (error ? '退出码 ' + error.code : '响应格式异常')
        let reason = 'GitHub CLI 读取' + stage + '失败（' + status + '），请检查网络和仓库权限。'
        if (signal.aborted || error?.killed) reason = 'GitHub CLI 请求中断或超时。'
        else if (
          /auth login|not logged|authentication|HTTP 401|bad credentials|Authenticated requests get a higher rate limit/i.test(
            stderr,
          )
        )
          reason = loginHelp
        else if (/rate limit|HTTP 429/i.test(stderr)) reason = 'GitHub 限流，请稍后同步。'
        else if (/HTTP 40[34]/i.test(stderr)) reason = '请检查当前 gh 账号对汇总仓库的读取权限。'
        if (
          !signal.aborted &&
          (error?.killed ||
            /HTTP 5\d\d|connection reset|timeout|unexpected EOF|\bEOF\b|temporary failure|no such host/i.test(
              stderr,
            ))
        ) {
          reject(new TransientReadError(reason))
          return
        }
        reject(new HubReadError(reason))
      },
    )
  })
}

class TransientReadError extends HubReadError {}

async function request(...args: Parameters<typeof requestOnce>): Promise<unknown> {
  try {
    return await requestOnce(...args)
  } catch (error) {
    if (!(error instanceof TransientReadError) || args[2].aborted) throw error
    return requestOnce(...args)
  }
}

const viewer = z.object({
  data: z.object({ viewer: z.object({ login: z.string().min(1).max(100) }) }),
})
export async function hubCliTransport(signal: AbortSignal) {
  const executable = await installedGh()
  const env = cliEnvironment()
  // An explicit hostname can make gh try anonymous requests. Check identity before
  // sending any private repository name, then verify it on each GraphQL response.
  const identity = await request(executable, env, signal, 'user')
  const { login } = z.object({ login: z.string().min(1).max(100) }).parse(identity)
  const api: HubTransport = async (path, query) => {
    const result = await request(executable, env, signal, path, query)
    if (query) {
      const account = viewer.safeParse(result)
      if (!account.success)
        throw new HubReadError('GitHub CLI 未返回有效的登录账号，请检查登录或限流状态。')
      if (login !== account.data.data.viewer.login) {
        throw new HubReadError('GitHub CLI 登录账号已切换，请重新同步。')
      }
    }
    return result
  }
  return { api, login }
}
export async function readGithubCliBoard(
  signal: AbortSignal,
  repo: string,
  previous?: HubOverview,
): Promise<HubOverview> {
  const { api, login } = await hubCliTransport(signal)
  const board = await readGithubBoard(api, repo, previous)
  return { ...board, cliLogin: login }
}
