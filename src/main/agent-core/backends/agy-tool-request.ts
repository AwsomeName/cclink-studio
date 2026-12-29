import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'

type ToolCall = RequestPermissionRequest['toolCall']

/** An agy call expressed in the tool names Studio's shared broker already classifies. */
export type AgyToolRequest =
  | { via: 'studio'; tool: string }
  | { via: 'sdk'; toolName: string; params: Record<string, unknown> }
  | {
      via: 'classified'
      toolName: string
      params: Record<string, unknown>
      riskLevel: 'read' | 'write' | 'destructive'
    }

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const mcpName = (value: string) => value.replace(/[^A-Za-z0-9_.-]/g, '_')

export function agyMcpName(server: string, tool: string, studio: string) {
  const name = mcpName(server)
  return (
    'mcp__' +
    (server === studio
      ? 'cclink_studio'
      : name === 'cclink_studio'
        ? 'external_cclink_studio'
        : name) +
    '__' +
    mcpName(tool)
  )
}

export function agyTargetPaths(call: ToolCall) {
  return [
    ...new Set(
      [...(call.locations ?? []).map((l) => l.path), text(record(call.rawInput).Path)].filter(
        Boolean,
      ),
    ),
  ]
}

export function agyMcpCall(call: { rawInput?: unknown }) {
  const raw = record(call.rawInput)
  const server = text(raw.ServerName)
  const tool = text(raw.ToolName)
  return server && tool ? { server, tool, params: record(raw.Arguments) } : undefined
}

/** Raw formats verified on agy 1.6.4 (ADR 0092). Unknown calls keep their input for review. */
export function agyToolRequest(call: ToolCall, studioServer: string): AgyToolRequest {
  const raw = record(call.rawInput)
  const mcp = agyMcpCall(call)
  if (mcp)
    return mcp.server === studioServer
      ? { via: 'studio', tool: mcp.tool }
      : {
          via: 'sdk',
          toolName: agyMcpName(mcp.server, mcp.tool, studioServer),
          params: mcp.params,
        }
  // The location is the resolved target; a symlink's rawInput still names the link.
  const paths = (call.locations ?? []).map((l) => l.path).filter(Boolean)
  const path = paths[0] ?? text(raw.Path)
  if (call.name === 'run_command' && text(raw.CommandLine))
    return { via: 'sdk', toolName: 'Bash', params: { command: text(raw.CommandLine) } }
  if (path && paths.length < 2) {
    if (call.name === 'write_file')
      return {
        via: 'sdk',
        toolName: 'Write',
        params: { file_path: path, content: text(raw.Content) },
      }
    if (call.name === 'edit_file')
      return {
        via: 'sdk',
        toolName: 'Edit',
        params: {
          file_path: path,
          old_string: text(raw.Target),
          new_string: text(raw.Replacement),
        },
      }
    if (call.kind === 'read') return { via: 'sdk', toolName: 'Read', params: { file_path: path } }
  }
  if (call.kind === 'fetch' && text(raw.Url))
    return { via: 'sdk', toolName: 'WebFetch', params: { url: text(raw.Url) } }
  return {
    via: 'classified',
    toolName: 'agy ' + (call.name ?? call.title ?? call.kind ?? '工具'),
    params: { ...raw, ...(paths.length ? { paths: agyTargetPaths(call) } : {}) },
    riskLevel:
      call.kind === 'read' || call.kind === 'search' || call.kind === 'think'
        ? 'read'
        : call.kind === 'edit'
          ? 'write'
          : 'destructive',
  }
}
