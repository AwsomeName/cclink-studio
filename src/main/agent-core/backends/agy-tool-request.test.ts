import { expect, it } from 'vitest'
import { agyToolRequest } from './agy-tool-request'

const server = 'cclink_studio_abc'
const map = (call: Record<string, unknown>) =>
  agyToolRequest({ toolCallId: 't', ...call } as never, server)

it('maps verified agy calls to the names the shared broker classifies', () => {
  expect(
    map({ name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'rm -rf a' } }),
  ).toEqual({ via: 'sdk', toolName: 'Bash', params: { command: 'rm -rf a' } })
  expect(
    map({ name: 'write_file', kind: 'edit', rawInput: { Path: '/p/a', Content: 'x' } }),
  ).toEqual({ via: 'sdk', toolName: 'Write', params: { file_path: '/p/a', content: 'x' } })
  expect(
    map({
      name: 'edit_file',
      kind: 'edit',
      rawInput: { Path: '/p/a', Target: 'x', Replacement: 'y' },
    }),
  ).toEqual({
    via: 'sdk',
    toolName: 'Edit',
    params: { file_path: '/p/a', old_string: 'x', new_string: 'y' },
  })
})

it('judges a symlink by its resolved target', () => {
  expect(
    map({
      name: 'read_file',
      kind: 'read',
      rawInput: { Path: '/p/link' },
      locations: [{ path: '/outside/secret' }],
    }),
  ).toMatchObject({ toolName: 'Read', params: { file_path: '/outside/secret' } })
})

it('separates Studio tools from other MCP servers', () => {
  const rawInput = { ToolName: 'open_page', Arguments: { url: 'x' } }
  expect(map({ rawInput: { ...rawInput, ServerName: server } })).toEqual({
    via: 'studio',
    tool: 'open_page',
  })
  for (const ServerName of ['cclink studio', 'cclink_studio'])
    expect(map({ rawInput: { ...rawInput, ServerName } })).toMatchObject({
      via: 'sdk',
      toolName: 'mcp__external_cclink_studio__open_page',
    })
  expect(map({ rawInput: { ...rawInput, ServerName: 'my srv' } })).toEqual({
    via: 'sdk',
    toolName: 'mcp__my_srv__open_page',
    params: { url: 'x' },
  })
})

it('treats an unknown call as destructive and keeps its input for review', () => {
  expect(map({ name: 'new_tool', kind: 'other', rawInput: { a: 1 } })).toEqual({
    via: 'classified',
    toolName: 'agy new_tool',
    params: { a: 1 },
    riskLevel: 'destructive',
  })
})
