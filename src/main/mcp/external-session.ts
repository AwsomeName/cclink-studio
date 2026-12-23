import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { guardAgentCommand } from '../agent-core/tools/space-source-protection'
import type { ToolDefinition } from '../agent-core/tools/types'
import type { McpClientManager } from './client-manager'

type Server = ReturnType<McpClientManager['runtimeServers']>[number]
export interface ExternalTool {
  definition: ToolDefinition
  qualifiedName: string
  signal: AbortSignal
  call(
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{
    content: { type: 'text'; text: string }[]
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }>
}

function transport(server: Server, root: string, signal: AbortSignal) {
  if (server.transport === 'stdio') {
    return new StdioClientTransport({
      ...guardAgentCommand(server.command!, server.args ?? []),
      cwd: root,
      stderr: 'ignore',
      env: server.credentials?.env,
    })
  }
  const url = new URL(server.url!)
  const options = {
    requestInit: { headers: server.credentials?.headers },
    fetch: async (input: string | URL, init?: RequestInit) => {
      if (new URL(input).origin !== url.origin) throw Error('MCP 请求地址已变化')
      return fetch(input, {
        ...init,
        redirect: 'error',
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      })
    },
  }
  return server.transport === 'http'
    ? new StreamableHTTPClientTransport(url, options)
    : new SSEClientTransport(url, options)
}

// Keep the name stable on resume, including when two servers export the same tool.
// Double underscores are reserved for the CLI server/tool boundary.
function publicName(server: string, tool: string) {
  const key = JSON.stringify([server, tool])
  const suffix = createHash('sha256').update(key).digest('hex').slice(0, 10)
  const label = (server.slice(0, 14) + '_' + tool)
    .replace(/[^a-zA-Z0-9-]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 22)
    .replace(/_$/, '')
  return 'ext_' + (label || 'tool') + '_' + suffix
}

// The credential store also holds ordinary process settings. Only exempt known
// non-secret flag/value pairs. Short tokens and unknown fields still need masking.
function credentialValues(credentials: Server['credentials']) {
  const flags = /^(DEBUG|VERBOSE|NO_COLOR|FORCE_COLOR|CI|NODE_NO_WARNINGS)$/i
  const env = Object.entries(credentials?.env ?? {})
    .filter(([key, value]) => !(flags.test(key) && /^(0|1|true|false)$/i.test(value)))
    .map(([, value]) => value)
  const values = [...env, ...Object.values(credentials?.headers ?? {})]
    .flatMap((v) => [v, v.replace(/^Bearer\s+/i, '')])
    .filter(Boolean)
    .flatMap((v) => [v, JSON.stringify(v).slice(1, -1)])
  return [...new Set(values)].sort((a, b) => b.length - a.length)
}

function redact(text: string, secrets: string[]) {
  for (const secret of secrets) text = text.replaceAll(secret, '[已隐藏]')
  return text
}

function redactFields(value: unknown, secrets: string[]): unknown {
  if (!secrets.length) return value
  if (typeof value === 'string') return redact(value, secrets)
  if (typeof value === 'number' && secrets.includes(String(value))) return '[已隐藏]'
  if (Array.isArray(value)) return value.map((item) => redactFields(item, secrets))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [redact(key, secrets), redactFields(item, secrets)]),
  )
}

function toolResult(response: Awaited<ReturnType<Client['callTool']>>, secrets: string[]) {
  const content = response.content
  const text = Array.isArray(content)
    ? content
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
    : ''
  const data = response.structuredContent
  const structuredContent =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (redactFields(data, secrets) as Record<string, unknown>)
      : undefined
  // Some CLI clients read only text. Include the data once in that representation,
  // even when the server supplied a separate human-readable summary.
  let output = redact(text, secrets)
  if (structuredContent) {
    const json = JSON.stringify(structuredContent)
    if (!output.includes(json)) output = output ? output + '\n' + json : json
  } else if (!output) {
    output = JSON.stringify(redactFields(content ?? null, secrets))
  }
  if (output.length > 1_048_576) throw Error()
  return {
    content: [{ type: 'text' as const, text: output }],
    ...(structuredContent ? { structuredContent } : {}),
    isError: !!response.isError,
  }
}

async function discover(
  server: Server,
  root: string,
  end: AbortSignal,
  timeoutMs: number,
): Promise<ExternalTool[]> {
  const client = new Client({ name: 'cclink-studio', version: '1.0.0' })
  const lifetime = new AbortController()
  const signal = AbortSignal.any([server.signal, end, lifetime.signal])
  if (signal.aborted || !server.current()) return []
  const close = () => {
    void client.close().catch(() => undefined)
  }
  signal.addEventListener('abort', close, { once: true })
  const timeout = setTimeout(() => lifetime.abort(), timeoutMs)

  const stopped = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(Error('MCP 已停止')), { once: true }),
  )
  try {
    const secrets = credentialValues(server.credentials)
    // Configured names cannot contain dots. Escape separator runs only for the
    // broker, keeping the original name in the published tool description.
    const brokerName = server.name.replace(/_{2,}|_$/g, (match) => '.'.repeat(match.length))
    const tools: ExternalTool[] = []
    const names = new Set<string>()
    const load = async () => {
      await client.connect(transport(server, root, signal), { signal })
      let cursor: string | undefined
      let pages = 0
      do {
        if (++pages > 8) throw Error()
        const page = await client.listTools({ cursor }, { signal })
        for (const tool of page.tools) {
          if (tools.length >= 128 || names.has(tool.name)) throw Error()
          names.add(tool.name)
          const qualifiedName = 'mcp__' + brokerName + '__' + tool.name
          if (
            !/^[A-Za-z0-9_.-]+$/.test(tool.name) ||
            qualifiedName.length > 200 ||
            tool.name.includes('__') ||
            qualifiedName.startsWith('mcp__cclink_studio__') ||
            tool.name === 'android_shell' ||
            secrets.some((v) => v.length >= 6 && tool.name.includes(v))
          )
            continue
          const schema = JSON.stringify(tool.inputSchema)
          if (
            schema.length > 65536 ||
            secrets.some((value) => value.length >= 6 && schema.includes(value))
          )
            continue
          tools.push({
            qualifiedName,
            signal,
            definition: {
              name: publicName(server.name, tool.name),
              description:
                '[' +
                server.name +
                ' / ' +
                tool.name +
                '] ' +
                redact((tool.description ?? '').slice(0, 1024), secrets),
              inputSchema: { ...tool.inputSchema, properties: tool.inputSchema.properties ?? {} },
              annotations: { readOnlyHint: false, destructiveHint: true },
            },
            async call(args, callSignal) {
              if (!server.current() || callSignal.aborted || signal.aborted)
                throw Error('外部 MCP 连接已关闭')
              const response = await client.callTool(
                { name: tool.name, arguments: args },
                undefined,
                { signal: AbortSignal.any([signal, callSignal]), timeout: 60000 },
              )
              if (!server.current() || signal.aborted || callSignal.aborted)
                throw Error('外部 MCP 连接已关闭')
              return toolResult(response, secrets)
            },
          })
        }
        cursor = page.nextCursor
      } while (cursor)
    }
    await Promise.race([load(), stopped])
    if (signal.aborted || !server.current()) throw Error('外部 MCP 连接已关闭')
    server.report('上次发现 ' + tools.length + ' 个工具')
    if (!tools.length) lifetime.abort()
    return tools
  } catch {
    if (!end.aborted && !server.signal.aborted)
      server.report(
        lifetime.signal.aborted ? '连接超时，请检查服务' : '连接或发现失败，请检查配置和凭证',
      )
    lifetime.abort()
    return []
  } finally {
    clearTimeout(timeout)
  }
}

/** One bounded discovery window per turn. Do not let a slow optional server block other tools. */
export async function discoverExternalTools(servers: Server[], root: string, end: AbortSignal) {
  const deadline = Date.now() + 10000
  const batches: ExternalTool[][] = []
  let index = 0
  await Promise.all(
    Array.from({ length: Math.min(servers.length, 6) }, async () => {
      while (index < servers.length && !end.aborted) {
        const i = index++
        if (Date.now() >= deadline) {
          servers[i].report('本轮发现超时')
          continue
        }
        batches[i] = await discover(servers[i], root, end, Math.max(1, deadline - Date.now()))
      }
    }),
  )
  return batches.flat().filter((t) => !t.signal.aborted)
}
