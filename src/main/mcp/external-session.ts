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
  ): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>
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

function redact(text: string, secrets: string[]) {
  for (const secret of secrets) text = text.replaceAll(secret, '[已隐藏]')
  return text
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
    const secrets = [
      ...Object.values(server.credentials?.env ?? {}),
      ...Object.values(server.credentials?.headers ?? {}),
    ]
      .flatMap((v) => [v, v.replace(/^Bearer\s+/i, '')])
      .filter(Boolean)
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
          const qualifiedName = 'mcp__' + server.name + '__' + tool.name
          if (
            !/^[A-Za-z0-9_.-]+$/.test(tool.name) ||
            qualifiedName.length > 200 ||
            tool.name.includes('__') ||
            server.name.includes('__') ||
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
              const content = response.content
              const text = Array.isArray(content)
                ? content
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n')
                : ''
              const output = text || JSON.stringify(response.structuredContent ?? content ?? null)
              if (output.length > 1_048_576) throw Error()
              return {
                content: [{ type: 'text', text: redact(output, secrets) }],
                isError: !!response.isError,
              }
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
