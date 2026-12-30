import { classifyAcpSessionOpenError } from './local-acp-backend'
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type NewSessionResponse,
  type NewSessionRequest,
  type ResumeSessionResponse,
  type ResumeSessionRequest,
  type SessionNotification,
  type ClientConnection,
} from '@agentclientprotocol/sdk'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { windowsOpenCodeEnvironment } from '../../runtime-components/windows-opencode'
import { killWindowsProcessTree } from '../runtime/windows-agent-cli'
import { guardAgentCommand } from '../tools/space-source-protection'
import type { OpenCodeLease } from '../../runtime-components/opencode-manager'

type Launch = Pick<
  OpenCodeLease,
  'executable' | 'version' | 'home' | 'model' | 'effort' | 'provider'
>
export function openCodeEnvironment(
  home: string,
  model: string,
  baseURL: string,
  token: string,
  provider = 'openai',
): NodeJS.ProcessEnv {
  // No inherited CLI credentials, project config, startup hooks or user MCP servers.
  return {
    HOME: home,
    PATH: '/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    ...(process.platform === 'win32' ? windowsOpenCodeEnvironment(home) : {}),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: 'true',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
    OPENCODE_DISABLE_CLAUDE_CODE: 'true',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      autoupdate: false,
      share: 'disabled',
      enabled_providers: [provider],
      model: provider + '/' + model,
      small_model: provider + '/' + model,
      agent: { title: { disable: true }, summary: { disable: true } },
      provider: { [provider]: { options: { apiKey: token, baseURL } } },
      permission: { '*': 'deny', 'studio_*': 'allow' },
    }),
  }
}

export async function openCodeSession(
  launch: Launch,
  signal: AbortSignal,
  endpoint?: {
    url: string
    token: string
    mcp: string
    previous: string | null
    update: (e: SessionNotification) => void
  },
) {
  const { home, version, model, effort } = launch
  const provider = launch.provider ?? 'openai'
  const cwd = join(home, 'empty')
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') await mkdir(join(home, 'tmp'), { recursive: true })
  signal.throwIfAborted()
  const args = guardAgentCommand(launch.executable, ['acp'])
  const child = spawn(args.command, args.args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    env: openCodeEnvironment(
      home,
      model,
      endpoint?.url ?? 'http://127.0.0.1:1/v1',
      endpoint?.token ?? 'probe',
      provider,
    ),
  })
  child.stderr.resume()
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  const app = client({ name: 'cclink-studio' })
    .onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' as const } }))
    .onNotification('session/update', ({ params }) => {
      if (!signal.aborted) endpoint?.update(params)
    })
  const connection: ClientConnection = app.connect(
    ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ),
  )
  const unexpected = () => connection.close(Error('OpenCode 进程已退出'))
  child.once('error', unexpected)
  child.once('exit', (code, signal) =>
    connection.close(Error('OpenCode 已退出（code=' + code + ', signal=' + signal + '）')),
  )
  child.stdin.on('error', unexpected)
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    connection.close(Error('OpenCode 连接结束'))
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        if (process.platform === 'win32') killWindowsProcessTree(child)
        else process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  }
  const close = async () => {
    signal.removeEventListener('abort', stop)
    stop()
    await closed
  }
  signal.addEventListener('abort', stop, { once: true })
  const deadline = setTimeout(stop, endpoint ? 60000 : 120000)
  try {
    const init = await connection.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    })
    if (
      init.protocolVersion !== PROTOCOL_VERSION ||
      init.agentInfo?.name !== 'OpenCode' ||
      init.agentInfo.version !== version ||
      !init.agentCapabilities?.mcpCapabilities?.http ||
      !init.agentCapabilities.sessionCapabilities?.resume
    )
      throw Error('OpenCode ACP 版本或权限能力不兼容')
    const mcpServers = endpoint
      ? [{ type: 'http' as const, name: 'studio', url: endpoint.mcp, headers: [] }]
      : []
    const previous = endpoint?.previous
    const classify = (error: unknown): never => {
      signal.throwIfAborted()
      throw classifyAcpSessionOpenError(
        error,
        previous ? 'resume' : 'new',
        'OpenCode',
        '请检查模型连接和项目密钥',
      )
    }
    const session = await (
      previous
        ? connection.agent.request<ResumeSessionResponse, ResumeSessionRequest>('session/resume', {
            sessionId: previous,
            cwd,
            mcpServers,
          })
        : connection.agent.request<NewSessionResponse, NewSessionRequest>('session/new', {
            cwd,
            mcpServers,
          })
    ).catch(classify)
    const sessionId = previous ?? ('sessionId' in session ? session.sessionId : undefined)
    if (typeof sessionId !== 'string' || !/^ses_[a-zA-Z0-9]+$/.test(sessionId))
      throw Error('OpenCode 会话标识无效')
    let options = session.configOptions ?? []
    // On cold starts 2.6.x can expose its built-in free catalog before loading
    // the isolated provider. Refresh the same session without ever prompting it.
    for (let attempt = 0; attempt < 8; attempt++) {
      const catalog = options.find((o) => o.id === 'model')
      // A resumed session may already name yesterday's model while today's catalog is still empty.
      if (
        catalog?.type === 'select' &&
        catalog.options.some((o) => 'value' in o && o.value === provider + '/' + model) &&
        (provider !== 'openai' || effort === 'default' || options.some((o) => o.id === 'effort'))
      )
        break
      await delay(Math.min(150 * 2 ** attempt, 2000), undefined, { signal })
      const ready = await connection.agent
        .request<
          ResumeSessionResponse,
          ResumeSessionRequest
        >('session/resume', { sessionId, cwd, mcpServers })
        .catch(classify)
      options = ready.configOptions ?? []
    }
    for (const [configId, value] of [
      ['model', provider + '/' + model],
      ['effort', provider === 'openai' ? effort : 'default'],
    ]) {
      const opt = options.find((o) => o.id === configId)
      if ((!opt || provider !== 'openai') && value === 'default') continue
      if (opt?.type !== 'select' || !opt.options.some((o) => 'value' in o && o.value === value))
        throw Error(
          configId === 'model'
            ? 'OpenCode 未返回所选服务商的模型，未发送请求，请检查版本或刷新模型'
            : 'OpenCode 不支持所选推理强度，请重新选择',
        )
      if (opt.currentValue === value) continue
      const result = await connection.agent.request('session/set_config_option', {
        sessionId,
        configId,
        value,
      })
      options = result.configOptions
      if (options.find((o) => o.id === configId)?.currentValue !== value)
        throw Error('OpenCode 配置未生效，已停止发送')
    }
    return { connection, sessionId, close, options }
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(deadline)
  }
}
export async function probeOpenCode(
  executable: string,
  version: string,
  home: string,
  signal: AbortSignal,
) {
  const session = await openCodeSession(
    { executable, version, home, model: 'gpt-5.4', effort: 'default' },
    signal,
  )
  try {
    const model = session.options.find((o) => o.id === 'model')
    if (model?.type !== 'select') throw Error('OpenCode 未返回模型列表')
    return model.options.flatMap((o) =>
      'value' in o && o.value.startsWith('openai/') ? [o.value.slice(7)] : [],
    )
  } finally {
    await session.close()
  }
}
