import { WebSearchToolModule } from '../../mcp/modules/web-search'
import { WebSearchService, DEFAULT_WEB_SEARCH_SETTINGS } from '../../web-search/web-search-service'
import { workspaceDirectoryIdentity } from '../../workspace/workspace-output'
import { localBackendModule } from '../../mcp/modules/local-backend'
import { LocalBackendService } from '../../local-backends/service'
import { fixture as backendFixture } from '../../local-backends/fixture.test-support'
import { backendDraft } from '../../../shared/local-backends'
import { PermissionManager } from '../../mcp/permission'
import { beforeEach } from 'vitest'

import { MemoryStore } from '../../personal-memory/store'
import { MemoryAgent } from '../../personal-memory/agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { request as httpRequest } from 'node:http'
import { PassThrough } from 'node:stream'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReminderToolModule } from '../../mcp/modules/reminders'
import { DataSourceToolModule } from '../../mcp/modules/data-source'
import { AndroidToolModule } from '../../mcp/modules/android'
import { BrowserToolModule } from '../../mcp/modules/browser'
import { FileService } from '../../fs/file-service'
import { ScheduledTaskToolModule } from '../../mcp/modules/scheduled-task'
import { cloudModule } from '../../mcp/modules/cloud-services'
import type { TrustedRendererGuard } from '../../ipc/trusted-renderer-guard'
import type { CloudService } from '../../cloud-services/service'
import {
  MAX_MCP_BATCH_REQUESTS,
  MAX_MCP_REQUEST_BYTES,
  CANCEL_TOOL_DRAIN_LIMIT_MS,
  McpToolHost,
  type ToolConfirmationInput,
} from './tool-host'
import type { ToolExecutionContext, ToolModule } from './types'

describe('McpToolHost tool session context', () => {
  let host: McpToolHost | null = null

  afterEach(async () => {
    await host?.stop()
    host = null
  })

  it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
    'authorizes private library management only for the bound interactive memory turn on %s',
    async (agentBackend) => {
      const root = await mkdtemp(join(tmpdir(), 'pm-grant-'))
      try {
        let mode: 'auto' | 'strict' | 'full' = 'full'
        const requestConfirmation = vi.fn(async () => false)
        host = new McpToolHost({
          getMode: () => mode,
          needsConfirmation: () => true,
          requestConfirmation,
        })
        const store = new MemoryStore(join(root, 'personal-memory.json'))
        const changed = vi.fn()
        const memory = new MemoryAgent(
          store,
          async (path) => path,
          () => true,
          {
            matches: (path, id) => path === root && id === root,
            workspaces: () => [{ id: 'business', path: '/work/business' }],
            changed,
          },
        )
        host.registerModule(memory)
        const port = await host.start()
        const next = async (run: string, path = root) => {
          const turn = { run, root: path, conversation: 'chat', agent: agentBackend }
          const prepared = await memory.prepare(turn, 'chat', '记住，按需整理')
          if (path === root) {
            expect(prepared.prompt).toContain('调整记忆')
            expect(memory.review('chat', run, path)).toBeUndefined()
          }
          return host!.createToolSession({
            conversationId: 'chat',
            agentRunId: run,
            agentBackend,
            trustedWorkspace: { kind: 'local', rootPath: path, workspaceKey: path },
          })
        }
        const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
          (
            await callMcp(port, token, 'tools/call', {
              name: 'personal_memory_' + name,
              arguments: args,
            })
          ).result
        const names = (token: string) => host!.getToolSessionTools(token).map((t) => t.name)
        const token = await next('full')
        expect(names(token)).toEqual([
          'personal_memory_library',
          'personal_memory_edit',
          'personal_memory_folder',
          'personal_memory_delete',
        ])
        mode = 'strict'
        const read = await call(token, 'library')
        expect(read.isError).toBeFalsy()
        const data = JSON.parse(read.content[0].text)
        const save = {
          revision: data.revision,
          draft: {
            folder: data.folders[0].id,
            title: '写作',
            text: '先给结论',
            workspace: 'business',
            agent: null,
            enabled: true,
            inject: false,
          },
        }
        expect((await call(token, 'edit', save)).isError).toBeFalsy()
        expect((await store.read()).entries[0]).toMatchObject(save.draft)
        expect(changed).toHaveBeenCalledOnce()
        expect(requestConfirmation).not.toHaveBeenCalled()
        for (const restricted of ['strict', 'auto'] as const) {
          mode = restricted
          const limited = await next(restricted)
          expect(names(limited)).toEqual([])
          expect((await call(limited, 'library')).isError).toBe(true)
          expect((await call(limited, 'edit', { ...save, revision: 2 })).isError).toBe(true)
        }
        mode = 'full'
        const ordinary = await next('ordinary', '/work/business')
        expect(names(ordinary)).toEqual([
          'personal_memory_search',
          'personal_memory_propose',
          'personal_memory_save',
        ])
        expect((await call(ordinary, 'library')).isError).toBe(true)
        expect((await call(ordinary, 'edit', { ...save, revision: 2 })).isError).toBe(true)
        expect((await call(token, 'library')).isError).toBe(true)
        const direct = { text: '跨项目写作偏好', scope: 'all' }
        const added = await call(ordinary, 'save', direct)
        expect(added.isError).toBeFalsy()
        const receipt = JSON.parse(added.content[0].text)
        expect(receipt).toMatchObject({ saved: true, searchable: false, scope: 'all' })
        const update = { ...direct, title: '跨项目', id: receipt.id, version: receipt.version }
        expect((await call(ordinary, 'save', update)).isError).toBeFalsy()
        expect((await store.read()).entries[0]).toMatchObject({ title: update.title, version: 2 })
        const another = await next('other', '/work/other')
        expect((await call(another, 'save', { ...update, version: 2 })).isError).toBe(true)
        for (const restricted of ['strict', 'auto'] as const) {
          mode = restricted
          const limited = await next('business-' + restricted, '/work/business')
          expect(names(limited)).not.toContain('personal_memory_save')
          expect((await call(limited, 'save', direct)).isError).toBe(true)
        }
        mode = 'full'
        const resumed = await next('resumed')
        expect((await call(resumed, 'library')).isError).toBeFalsy()
        host.setModuleEnabled('personal-memory', false)
        expect(names(resumed)).toEqual([])
        const turn = {
          run: 'off',
          root: '/work/business',
          conversation: 'chat',
          agent: agentBackend,
        }
        const disabled = await memory.prepare(turn, 'chat', '记住，禁止保存')
        expect(disabled).toMatchObject({ reset: true, prompt: '' })
        expect(memory.review('chat', 'off', turn.root)).toBeUndefined()
        expect((await memory.prepare({ ...turn, root }, 'chat', '整理')).prompt).toBe('')
        await memory.confirmReset('chat')
        expect(
          (
            await call(resumed, 'delete', {
              revision: 4,
              id: (await store.read()).entries[0].id,
              kind: 'note',
            })
          ).isError,
        ).toBe(true)
        expect((await store.read()).revision).toBe(4)
        await store.update((s) => {
          s.folders[0].search = true
          s.entries[0].inject = true
        })
        expect((await memory.prepare(turn, 'chat', '记住，禁止保存')).prompt).toBe('')
        host.setModuleEnabled('personal-memory', true)
        expect((await memory.prepare(turn, 'chat', '记住，重新启用')).prompt).toContain(direct.text)
        expect(memory.review('chat', 'off', turn.root)?.text).toBe('重新启用')
        await memory.confirmSent('chat', 'off')
        host.setModuleEnabled('personal-memory', false)
        const off = await memory.prepare(turn, 'chat', '记住，禁止保存')
        expect(off).toMatchObject({ reset: true, prompt: '' })
        expect(memory.review('chat', 'off', turn.root)).toBeUndefined()
        host.setModuleEnabled('personal-memory', true)
        expect((await memory.prepare(turn, 'chat', '')).reset).toBe(true)
        await memory.confirmReset('chat')
        expect((await memory.prepare(turn, 'chat', '')).reset).toBe(false)
      } finally {
        await host?.stop()
        host = null
        await rm(root, { recursive: true, force: true })
      }
    },
  )

  it('delivers browser screenshots as MCP image content after normal authorization', async () => {
    const screenshot =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR0kAAAAASUVORK5CYII='
    const execute = vi.fn(async () => ({ screenshot }))
    const requestConfirmation = vi.fn(async () => true)
    host = new McpToolHost({ needsConfirmation: () => true, requestConfirmation })
    host.registerModule({
      ...createModule(execute),
      name: 'browser',
      tools: [
        {
          name: 'browser_screenshot',
          description: 'Screenshot',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
      ],
    })
    const port = await host.start()
    const token = host.createToolSession({ conversationId: 'images', agentRunId: 'image-run' })
    const response = await callMcp(port, token, 'tools/call', {
      name: 'browser_screenshot',
      arguments: {},
    })
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    expect(response.result).toEqual({
      content: [{ type: 'image', data: screenshot, mimeType: 'image/png' }],
    })
    execute.mockResolvedValueOnce({ screenshot: 'private-invalid-payload' })
    const invalid = await callMcp(port, token, 'tools/call', {
      name: 'browser_screenshot',
      arguments: {},
    })
    expect(invalid.result.isError).toBe(true)
    expect(JSON.stringify(invalid)).not.toContain('private-invalid-payload')
    requestConfirmation.mockResolvedValueOnce(false)
    const denied = await callMcp(port, token, 'tools/call', {
      name: 'browser_screenshot',
      arguments: {},
    })
    expect(denied.result.isError).toBe(true)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it.each(['disable', 'release'])(
    'stops before execution after %s during approval',
    async (action) => {
      let resolve!: (ok: boolean) => void
      const wait = new Promise<boolean>((done) => {
        resolve = done
      })
      const requestConfirmation = vi.fn(() => wait)
      const execute = vi.fn(async () => ({ ok: true }))
      host = new McpToolHost({
        getMode: () => 'strict',
        needsConfirmation: () => true,
        requestConfirmation,
      })
      host.registerModule(createModule(execute))
      const port = await host.start()
      const token = host.createToolSession({ allowedTools: ['mcp__cclink_studio__test_*'] })
      const response = callMcp(port, token, 'tools/call', { name: 'test_write', arguments: {} })
      try {
        await vi.waitFor(() => expect(requestConfirmation).toHaveBeenCalledOnce())
        if (action === 'disable') host.setModuleEnabled('test', false)
        else host.releaseToolSession(token)
      } finally {
        resolve(true)
      }
      expect((await response).result.isError).toBe(true)
      expect(execute).not.toHaveBeenCalled()
    },
  )
  it.each(['full', 'auto', 'strict'] as const)(
    'enforces a frozen task limit on list and direct calls in %s',
    async (permissionMode) => {
      const execute = vi.fn(async () => ({ ok: true }))
      host = new McpToolHost({
        needsConfirmation: () => false,
        requestConfirmation: async () => true,
      })
      host.registerModule(createModule(execute))
      const port = await host.start()
      const allowedTools = ['other']
      const token = host.createToolSession({
        allowedTools,
        permissionMode,
        agentBackend: 'codex',
        trustedWorkspace: { kind: 'local', rootPath: '/tmp', workspaceKey: '/tmp' },
      })
      allowedTools.push('test_write')
      expect(host.getToolSessionTools(token)).toEqual([])
      expect((await callMcp(port, token, 'tools/list', {})).result.tools).toEqual([])
      expect(
        (await callMcp(port, token, 'tools/call', { name: 'test_write', arguments: {} })).result
          .isError,
      ).toBe(true)
      expect(execute).not.toHaveBeenCalled()
    },
  )
  it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
    'uses the same turn for %s inventory, execution and revocation',
    async (agentBackend) => {
      const requestConfirmation = vi.fn(async () => false)
      let mode: 'strict' | 'full' | 'auto' = 'full'
      host = new McpToolHost({
        getMode: () => mode,
        needsConfirmation: () => true,
        requestConfirmation,
      })
      const message = vi.fn(() => 'sent')
      const command = vi.fn(async () => ({
        ok: true,
        saved: 'sample',
        items: [{ file: 'sample', enabled: true, upcoming: [] }],
      }))
      host.registerModule(
        new ReminderToolModule(
          { notifications: { message }, command } as never,
          async () => undefined,
          () => ({ status: 'running', startedAt: Date.now() }) as never,
        ),
      )
      const shell = vi.fn(async () => ({ stdout: 'sample' }))
      host.registerModule(new AndroidToolModule({ isConnected: () => true, shell } as never))
      host.registerModule(new ScheduledTaskToolModule({} as never))
      const rootPath = process.cwd()
      const workspace = vi.fn(async () => ({ ok: true, value: { accounts: [], items: [] } }))
      host.registerModule(
        cloudModule(
          {
            workspaceActivation: () => ({ workspacePath: rootPath, generation: 1 }),
          } as TrustedRendererGuard,
          () => ({ workspace }) as unknown as CloudService,
          () => true,
        ),
      )
      const port = await host.start()
      const context = {
        conversationId: 'backend-' + 'b'.repeat(64),
        agentRunId: 'run',
        agentBackend,
        trustedWorkspace: { kind: 'local' as const, rootPath, workspaceKey: rootPath },
      }
      const visible = host.getToolsVisibleTo(context).map((t) => t.name)
      const direct = ['cloud_manage', 'scheduled_task_manage', 'android_shell']
      expect(visible).toEqual(expect.arrayContaining(direct))
      const token = host.createToolSession({
        ...context,
        ...(agentBackend === 'opencode' ? { backendToolNames: visible } : {}),
      })
      const names = host.getToolSessionTools(token).map((t) => t.name)
      expect(names).toEqual(visible)
      const bot = host.getToolsVisibleTo({
        ...context,
        conversationId: 'owner-desk-test',
        ownerSession: { ownerId: 'test', affairId: null },
      })
      expect(bot).toEqual([])
      const worker = host.getToolsVisibleTo({
        ...context,
        conversationId: 'bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f52',
      })
      expect(worker.map((t) => t.name)).toEqual(expect.arrayContaining(direct))
      const call = async (t: string, name: string, args: Record<string, unknown>) =>
        (await callMcp(port, t, 'tools/call', { name, arguments: args })).result
      mode = 'strict'
      expect((await call(token, 'cloud_manage', { action: 'accounts' })).isError).toBeUndefined()
      expect(workspace).toHaveBeenCalledOnce()
      expect((await call(token, 'reminder_list', { scope: 'personal' })).isError).toBeUndefined()
      expect(
        (await call(token, 'reminder_save', { title: 'sample', minutesFromNow: 10 })).isError,
      ).toBeUndefined()
      expect(command).toHaveBeenCalledTimes(2)
      expect((await call(token, 'notify_user', { body: 'sample' })).isError).toBeUndefined()
      expect(message).toHaveBeenCalledOnce()
      expect(
        (await call(token, 'android_shell', { command: 'echo sample' })).isError,
      ).toBeUndefined()
      expect(shell).toHaveBeenCalledExactlyOnceWith('echo sample')
      expect(requestConfirmation).not.toHaveBeenCalled()
      const next = host.createToolSession({ ...context, agentRunId: 'next' })
      for (const tool of direct)
        expect(host.getToolSessionTools(next).some((t) => t.name === tool)).toBe(false)
      expect(
        (await call(next, 'cloud_manage', { action: 'accounts', permissionMode: 'full' })).isError,
      ).toBe(true)
      expect((await call(next, 'notify_user', { body: 'sample' })).isError).toBe(true)
      expect(requestConfirmation).toHaveBeenCalledOnce()
      expect(message).toHaveBeenCalledOnce()
      mode = 'auto'
      const auto = host.createToolSession({ ...context, agentRunId: 'auto' })
      const tools = host.getToolSessionTools(auto).map((t) => t.name)
      expect(tools).toContain('cloud_service')
      expect(tools).not.toContain('cloud_manage')
      expect((await call(auto, 'cloud_manage', { action: 'accounts' })).isError).toBe(true)
      mode = 'full'
      expect(
        host
          .getToolSessionTools(host.createToolSession({ ...context, agentRunId: 'again' }))
          .some((t) => t.name === 'cloud_manage'),
      ).toBe(true)
      host.setModuleEnabled('cloud-services', false)
      expect((await call(token, 'cloud_manage', { action: 'accounts' })).isError).toBe(true)
      expect(workspace).toHaveBeenCalledOnce()
    },
  )

  it.each(['codex', 'claude-code'] as const)(
    'executes only resource-bound direct tools without a project on %s',
    async (agentBackend) => {
      const shell = vi.fn(async () => ({ stdout: 'ok' }))
      const saveQuery = vi.fn(async () => ({ id: 'saved' }))
      const requestConfirmation = vi.fn(async () => false)
      host = new McpToolHost({ needsConfirmation: () => true, requestConfirmation })
      host.registerModule(new AndroidToolModule({ isConnected: () => true, shell } as never))
      host.registerModule(new DataSourceToolModule({ saveQuery } as never))
      host.registerModule(new ScheduledTaskToolModule({} as never))
      const port = await host.start()
      const global = {
        conversationId: 'agent-default',
        trustedWorkspace: { kind: 'global' as const, workspaceKey: null },
        agentBackend,
      }
      const call = async (token: string, name: string, args: Record<string, unknown>) =>
        (await callMcp(port, token, 'tools/call', { name, arguments: args })).result
      const token = host.createToolSession({ ...global, permissionMode: 'full', agentRunId: 'r1' })
      const names = host.getToolSessionTools(token).map((t) => t.name)
      expect(names).toContain('android_shell')
      expect(names).toContain('data_source_save_query')
      expect(names).not.toContain('scheduled_task_manage')
      const scoped = host.createToolSession({
        ...global,
        permissionMode: 'full',
        agentRunId: 'browser',
        agentScope: { kind: 'browser', instanceId: 'page' },
      })
      expect(host.getToolSessionTools(scoped).map((t) => t.name)).not.toContain('android_shell')
      expect((await call(scoped, 'android_shell', { command: 'echo ok' })).isError).toBe(true)
      expect((await call(token, 'android_shell', { command: 'echo ok' })).isError).toBeFalsy()
      const query = { sourceId: 'test', collection: 'test', name: 'test', query: {} }
      expect((await call(token, 'data_source_save_query', query)).isError).toBeFalsy()
      for (const permissionMode of ['auto', 'strict'] as const) {
        const next = host.createToolSession({
          ...global,
          permissionMode,
          agentRunId: permissionMode,
        })
        expect((await call(next, 'android_shell', { command: 'echo ok' })).isError).toBe(true)
        expect((await call(next, 'data_source_save_query', query)).isError).toBe(true)
      }
      host.setModuleEnabled('android', false)
      expect((await call(token, 'android_shell', { command: 'echo ok' })).isError).toBe(true)
      expect(shell).toHaveBeenCalledOnce()
      expect(saveQuery).toHaveBeenCalledOnce()
      expect(requestConfirmation).not.toHaveBeenCalled()
    },
  )
  it('passes global file grants through MCP to device and browser actions for one turn', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-global-files-'))
    try {
      const path = join(dir, 'sample.txt')
      await writeFile(path, 'sample')
      const files = new FileService({ getActiveWorkspace: () => null })
      const pushFile = vi.fn(async () => 'ok')
      const setInputFiles = vi.fn(async () => {})
      const page = { url: () => 'https://example.test/', locator: () => ({ setInputFiles }) }
      const bridge = {
        getPage: () => page,
        getActiveTabId: () => 'tab',
        getPageById: () => page,
        switchToPage: vi.fn(async () => {}),
      }
      let mode: 'full' | 'auto' | 'strict' = 'full'
      host = new McpToolHost({
        getMode: () => mode,
        needsConfirmation: () => false,
        requestConfirmation: async () => true,
      })
      host.registerModule(
        new AndroidToolModule({ isConnected: () => true, pushFile } as never, undefined, files),
      )
      host.registerModule(new BrowserToolModule(bridge as never, null, null, null, null, files))
      const port = await host.start()
      const context = {
        conversationId: 'global',
        agentBackend: 'codex' as const,
        trustedWorkspace: { kind: 'global' as const, workspaceKey: null },
      }
      const first = host.createToolSession({ ...context, agentRunId: 'first' })
      const actions = [
        ['android_push_file', { local: path, remote: '/sdcard/sample.txt' }, 'android'],
        ['browser_upload_file', { selector: '#file', paths: [path] }, 'browser'],
      ] as const
      const call = async (token: string, name: string, args: Record<string, unknown>) =>
        (await callMcp(port, token, 'tools/call', { name, arguments: args })).result
      mode = 'auto'
      for (const [name, args] of actions) {
        const result = await call(first, name, args)
        expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
      }
      for (const next of ['auto', 'strict'] as const) {
        mode = next
        const token = host.createToolSession({ ...context, agentRunId: next })
        for (const [name, args] of actions)
          expect((await call(token, name, { ...args, fullLocalAccess: true })).isError).toBe(true)
      }
      for (const [name, args, module] of actions) {
        host.setModuleEnabled(module, false)
        expect((await call(first, name, args)).isError).toBe(true)
      }
      expect(pushFile).toHaveBeenCalledExactlyOnceWith(path, '/sdcard/sample.txt')
      expect(setInputFiles).toHaveBeenCalledExactlyOnceWith([path])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps full access tools visible and callable during board design sessions', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    const tools = [
      'board_read',
      'workspace_command',
      'editor_write',
      'editor_move',
      'owner_command',
      'terminal_read',
      'delegate',
    ]
    host = new McpToolHost({ needsConfirmation: () => false, requestConfirmation: vi.fn() })
    host.registerModule({
      ...createModule(execute),
      tools: tools.map((name) => ({ ...createModule().tools[0], name })),
    })
    const port = await host.start()
    const token = host.createToolSession({
      agentBackend: 'codex',
      permissionMode: 'full',
      agentRunId: 'pcb',
      conversationId: 'c',
      trustedWorkspace: { kind: 'local', rootPath: '/workspace', workspaceKey: '/workspace' },
      boardDesign: {},
    })
    const list = await callMcp(port, token, 'tools/list', {})
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(tools)
    for (const name of tools) {
      const result = await callMcp(port, token, 'tools/call', {
        name,
        arguments: {},
      })
      expect(result.result.isError).not.toBe(true)
    }
    expect(execute).toHaveBeenCalledTimes(tools.length)
    expect(host.getToolsVisibleTo({})).toHaveLength(tools.length)
    // Switching back to auto/strict still applies normal confirmation policy instead of a PCB allowlist.
    const strictToken = host.createToolSession({
      agentBackend: 'codex',
      permissionMode: 'strict',
      agentRunId: 'pcb-strict',
      conversationId: 'c',
      trustedWorkspace: { kind: 'local', rootPath: '/workspace', workspaceKey: '/workspace' },
      boardDesign: {},
    })
    const strictList = await callMcp(port, strictToken, 'tools/list', {})
    expect(strictList.result.tools.map((t: { name: string }) => t.name)).toEqual(tools)
  })

  it('keeps web search behind the host turn, live backend switch and visible-browser scope in every mode', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ results: [{ url: 'https://example.org/' }], content: 'body' }),
    )
    const service = new WebSearchService({
      statePath: 'unused',
      resolveAgentKey: () => 'test-only',
      resolveOwnKey: () => null,
      fetch: fetchImpl,
    })
    await service.saveSettings({ ...DEFAULT_WEB_SEARCH_SETTINGS, enabled: true })
    let mode: 'full' | 'auto' | 'strict' = 'full'
    const requestConfirmation = vi.fn(async () => false)
    host = new McpToolHost({
      getMode: () => mode,
      needsConfirmation: () => false,
      requestConfirmation,
    })
    host.registerModule(new WebSearchToolModule(service))
    const port = await host.start()
    let turnIndex = 0
    const turn = (forceVisibleBrowser = false) =>
      host!.createToolSession({
        agentBackend: 'codex',
        agentRunId: 'search-' + ++turnIndex,
        conversationId: 'search',
        forceVisibleBrowser,
        trustedWorkspace: { kind: 'local', rootPath: '/workspace', workspaceKey: '/workspace' },
      })
    const invoke = async (token: string, name: string) =>
      (
        await callMcp(port, token, 'tools/call', {
          name,
          arguments: name === 'web_search' ? { query: 'query' } : { url: 'https://example.org/' },
        })
      ).result
    let latest = ''
    for (const next of ['full', 'auto', 'strict', 'full'] as const) {
      mode = next
      latest = turn()
      expect(host.getToolSessionTools(latest).map((t) => t.name)).toEqual([
        'web_search',
        'web_fetch',
      ])
      for (const name of ['web_search', 'web_fetch']) {
        const result = await invoke(latest, name)
        expect(result.isError).toBeFalsy()
        expect(JSON.parse(result.content[0].text).success).toBe(true)
      }
    }
    expect(requestConfirmation).not.toHaveBeenCalled()
    const hidden = turn(true)
    expect(host.getToolSessionTools(hidden)).toHaveLength(0)
    expect((await invoke(hidden, 'web_search')).isError).toBe(true)
    await service.saveSettings({
      ...DEFAULT_WEB_SEARCH_SETTINGS,
      enabled: true,
      backends: { codex: false, claudeCode: false, owner: false },
    })
    expect((await invoke(latest, 'web_fetch')).isError).toBe(true)
    expect(host.getToolSessionTools(turn())).toHaveLength(0)
    expect(fetchImpl).toHaveBeenCalledTimes(8)
  })

  it('hides a module per session: neither listed nor callable when isVisible is false', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({ needsConfirmation: () => false, requestConfirmation: vi.fn() })
    host.registerModule({
      ...createModule(execute),
      name: 'web-search',
      isVisible: (context) => context?.agentBackend === 'codex',
      tools: [
        {
          name: 'web_search',
          description: 'Search',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
      ],
    })
    const port = await host.start()
    const hidden = host.createToolSession({ conversationId: 'c', agentBackend: 'claude-code' })
    const shown = host.createToolSession({ conversationId: 'c', agentBackend: 'codex' })
    const names = async (token: string) =>
      ((await callMcp(port, token, 'tools/list', {})).result.tools as Array<{ name: string }>).map(
        (tool) => tool.name,
      )
    expect(await names(hidden)).not.toContain('web_search')
    expect(await names(shown)).toContain('web_search')
    const refused = await callMcp(port, hidden, 'tools/call', { name: 'web_search', arguments: {} })
    expect(refused.result.isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
    expect(host.getToolsVisibleTo({ agentBackend: 'codex' }).map((tool) => tool.name)).toContain(
      'web_search',
    )
  })

  it.each(['session-worktree', 'capability-definition'] as const)(
    '%s uses the registered project for cloud scope, grants and reminders in a session checkout',
    async (execution) => {
      const root = process.cwd()
      const { authorizeCloudRequest } = await import('./run-access')
      const workspace = vi.fn(async (scope, input) => {
        expect(authorizeCloudRequest(scope.agent, input, root)).toBe(true)
        expect(authorizeCloudRequest(scope.agent, input, '/tree')).toBe(false)
        return { ok: true, value: { accounts: [] } }
      })
      const command = vi.fn(async () => ({ ok: true, items: [] }))
      host = new McpToolHost({
        getMode: () => 'full',
        needsConfirmation: () => false,
        requestConfirmation: async () => false,
      })
      host.registerModule(
        cloudModule(
          {
            workspaceActivation: () => ({ workspacePath: root, generation: 1 }),
          } as TrustedRendererGuard,
          () => ({ workspace }) as unknown as CloudService,
          () => true,
        ),
      )
      host.registerModule(
        new ReminderToolModule(
          { command } as never,
          async () => undefined,
          () => undefined,
        ),
      )
      const port = await host.start()
      const token = host.createToolSession({
        conversationId: 'agent-default',
        agentRunId: 'r',
        agentBackend: 'codex',
        trustedWorkspace: {
          kind: 'local',
          workspaceKey: root,
          rootPath: '/tree',
          execution,
        },
      })
      for (const [name, args] of [
        ['cloud_manage', { action: 'accounts' }],
        ['reminder_list', { scope: 'project' }],
      ] as const)
        expect(
          (await callMcp(port, token, 'tools/call', { name, arguments: args })).result.isError,
        ).toBeFalsy()
      expect(workspace).toHaveBeenCalledOnce()
      expect(command).toHaveBeenCalledWith({ action: 'list', scope: root }, true)
    },
  )

  it('keeps the MCP inventory stable across project switches and checks live access on calls', async () => {
    let active = '/a'
    const cloud = cloudModule(
      {
        workspaceActivation: () => ({ workspacePath: active, generation: 1 }),
      } as TrustedRendererGuard,
      () => ({}) as CloudService,
      () => true,
    )
    const cloudCall = vi.spyOn(cloud, 'execute')
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({ needsConfirmation: () => false, requestConfirmation: vi.fn() })
    host.registerModule(cloud)
    host.registerModule(createModule(execute))
    const port = await host.start()
    const start = (rootPath: string, agentRunId: string) =>
      host!.createToolSession({
        conversationId: 'chat-' + rootPath,
        agentRunId,
        agentBackend: 'codex',
        trustedWorkspace: { kind: 'local', rootPath, workspaceKey: rootPath },
      })
    const names = async (token: string) =>
      (await callMcp(port, token, 'tools/list')).result.tools.map((t: { name: string }) => t.name)
    const call = async (token: string, name: string) =>
      (await callMcp(port, token, 'tools/call', { name, arguments: { action: 'list' } })).result

    const a = start('/a', 'first')
    const expected = host.getToolSessionTools(a).map((tool) => tool.name)
    expect(expected).toContain('cloud_service')
    // Switch after Codex configuration, before its first HTTP tools/list.
    active = '/b'
    const b = start('/b', 'second')
    const background = start('/a', 'third')
    expect(await names(a)).toEqual(expected)
    expect((await call(a, 'cloud_service')).isError).toBe(true)
    expect((await call(a, 'test_write')).isError).toBeUndefined()
    expect(execute).toHaveBeenCalledWith(
      'test_write',
      expect.anything(),
      expect.objectContaining({
        trustedWorkspace: expect.objectContaining({ rootPath: '/a' }),
      }),
    )
    active = '/a'
    expect(await names(b)).toEqual(expected)
    expect(await names(background)).not.toContain('cloud_service')
    expect((await call(b, 'cloud_service')).isError).toBe(true)
    expect((await call(background, 'cloud_service')).isError).toBe(true)
    expect(cloudCall).not.toHaveBeenCalled()
    host.setModuleEnabled('test', false)
    expect((await call(a, 'test_write')).isError).toBe(true)
    expect(execute).toHaveBeenCalledTimes(1)
    host.releaseToolSession(a)
    await host.cancelToolSession(b)
    for (const token of [a, b]) expect(() => host!.getToolSessionTools(token)).toThrow('已结束')
  })

  it('attaches conversationId to tool confirmation requests', async () => {
    const requestConfirmation = vi.fn(async () => true)
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({
      needsConfirmation: () => true,
      requestConfirmation,
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const token = host.createToolSession({
      conversationId: 'conv-123',
      workspaceKey: '/workspace/a',
      trustedWorkspace: {
        kind: 'local',
        rootPath: '/workspace/a',
        workspaceKey: '/workspace/a',
      },
      agentRunId: 'run-123',
      agentGoal: 'write the file',
    })

    const response = await fetch(`http://127.0.0.1:${port}/mcp?session=${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'test_write', arguments: { value: 1 } },
      }),
    })

    expect(response.status).toBe(200)
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining<ToolConfirmationInput>({
        conversationId: 'conv-123',
        runId: 'run-123',
        toolName: 'test_write',
        params: { value: 1 },
        riskLevel: 'write',
      }),
    )
    expect(execute).toHaveBeenCalledWith(
      'test_write',
      { value: 1 },
      expect.objectContaining({
        conversationId: 'conv-123',
        workspaceKey: '/workspace/a',
        trustedWorkspace: {
          kind: 'local',
          rootPath: '/workspace/a',
          workspaceKey: '/workspace/a',
        },
        agentRunId: 'run-123',
        agentGoal: 'write the file',
        confirmationGranted: true,
        abortSignal: expect.any(AbortSignal),
      }),
    )
  })

  it('cancels a pending confirmation for the exact run before the tool can execute', async () => {
    let resolveConfirmation!: (approved: boolean) => void
    const requestConfirmation = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirmation = resolve
        }),
    )
    const cancelForRun = vi.fn((conversationId: string, runId: string) => {
      expect({ conversationId, runId }).toEqual({
        conversationId: 'conversation-1',
        runId: 'run-1',
      })
      resolveConfirmation(false)
    })
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({
      needsConfirmation: () => true,
      requestConfirmation,
      cancelForRun,
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const token = host.createToolSession({
      conversationId: 'conversation-1',
      workspaceKey: '/workspace/a',
      agentRunId: 'run-1',
    })
    const responsePromise = callMcp(port, token, 'tools/call', {
      name: 'test_write',
      arguments: { value: 1 },
    })
    await vi.waitFor(() => expect(requestConfirmation).toHaveBeenCalledTimes(1))

    await host.cancelToolSession(token)
    const response = await responsePromise

    expect(cancelForRun).toHaveBeenCalledWith('conversation-1', 'run-1')
    expect(response.result.isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it('releases borrowed resources without signalling run cancellation on normal completion', async () => {
    const execute = vi.fn(
      async (_name: string, _args: unknown, _context?: ToolExecutionContext) => ({
        ok: true,
      }),
    )
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const token = host.createToolSession({ conversationId: 'normal', agentRunId: 'normal' })
    await callMcp(port, token, 'tools/call', { name: 'test_write', arguments: { value: 1 } })
    const context = execute.mock.calls[0][2]
    expect(context?.sessionEndSignal?.aborted).toBe(false)
    host.releaseToolSession(token)
    expect(context?.sessionEndSignal?.aborted).toBe(true)
    expect(context?.abortSignal?.aborted).toBe(false)
  })

  it('signals an already-started cooperative tool when its exact run is cancelled', async () => {
    let observedSignal: AbortSignal | undefined
    const execute = vi.fn(
      async (
        _toolName: string,
        _args: Record<string, unknown>,
        context?: { abortSignal?: AbortSignal },
      ) =>
        new Promise<never>((_resolve, reject) => {
          observedSignal = context?.abortSignal
          context?.abortSignal?.addEventListener('abort', () => reject(new Error('tool aborted')), {
            once: true,
          })
        }),
    )
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const token = host.createToolSession({
      conversationId: 'conversation-1',
      workspaceKey: '/workspace/a',
      agentRunId: 'run-1',
    })
    const responsePromise = callMcp(port, token, 'tools/call', {
      name: 'test_write',
      arguments: { value: 1 },
    })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))

    const cancellation = host.cancelToolSession(token)
    const response = await responsePromise
    await cancellation

    expect(observedSignal?.aborted).toBe(true)
    expect(response.result.isError).toBe(true)
    expect(response.result.content[0]?.text).toContain('tool aborted')
  })

  it('keeps cancellation pending until a signal-ignorant in-flight tool settles', async () => {
    let finishTool!: (value: { ok: boolean }) => void
    const execute = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          finishTool = resolve
        }),
    )
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const token = host.createToolSession({
      conversationId: 'conversation-1',
      workspaceKey: '/workspace/a',
      agentRunId: 'run-1',
    })
    const responsePromise = callMcp(port, token, 'tools/call', {
      name: 'test_write',
      arguments: { value: 1 },
    })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))

    let cancellationSettled = false
    const cancellation = host.cancelToolSession(token).finally(() => {
      cancellationSettled = true
    })
    await Promise.resolve()
    expect(cancellationSettled).toBe(false)

    finishTool({ ok: true })
    await cancellation
    const response = await responsePromise

    expect(cancellationSettled).toBe(true)
    expect(response.result.isError).toBe(true)
    expect(response.result.content[0]?.text).toContain('run 已取消')
  })

  it('stops waiting for a signal-ignorant tool once the drain limit passes', async () => {
    const execute = vi.fn(() => new Promise<never>(() => {}))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const token = host.createToolSession({
      conversationId: 'conversation-1',
      workspaceKey: '/workspace/a',
      agentRunId: 'run-1',
    })
    void callMcp(port, token, 'tools/call', {
      name: 'test_write',
      arguments: { value: 1 },
    }).catch(() => undefined)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))

    vi.useFakeTimers()
    try {
      let settled = false
      const cancellation = host.cancelToolSession(token).then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(CANCEL_TOOL_DRAIN_LIMIT_MS - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await cancellation
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('未在限时内收尾'), { pending: 1 })
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('enforces a module runtime policy even when global auto mode allows the tool', async () => {
    const requestConfirmation = vi.fn(async () => true)
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation,
    })
    host.registerModule({
      ...createModule(execute),
      getExecutionPolicy: async () => ({
        requireConfirmation: true,
        riskLevel: 'destructive',
        reason: '最终发布动作',
        allowAlways: false,
      }),
    })
    const port = await host.start()
    const token = host.createToolSession({})

    await fetch(`http://127.0.0.1:${port}/mcp?session=${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'test_write', arguments: { value: 2 } },
      }),
    })

    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: '最终发布动作',
        allowAlways: false,
        riskLevel: 'destructive',
      }),
    )
    expect(execute).toHaveBeenCalledWith(
      'test_write',
      { value: 2 },
      expect.objectContaining({ confirmationGranted: true, abortSignal: expect.any(AbortSignal) }),
    )
  })

  it('forces destructive annotations through confirmation even when auto/Always says allow', async () => {
    const requestConfirmation = vi.fn(async () => true)
    const execute = vi.fn(async () => ({ uninstalled: true }))
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation,
    })
    host.registerModule({
      ...createModule(execute),
      tools: [
        {
          ...createModule(execute).tools[0],
          name: 'android_uninstall_package',
          annotations: { readOnlyHint: false, destructiveHint: true },
        },
      ],
    })
    const port = await host.start()
    const token = host.createToolSession({})

    const response = await callMcp(port, token, 'tools/call', {
      name: 'android_uninstall_package',
      arguments: { packageName: 'com.example.canary' },
    })

    expect(response.result.isError).not.toBe(true)
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ riskLevel: 'destructive', allowAlways: false }),
    )
    expect(execute).toHaveBeenCalledOnce()
  })

  it('rejects stale android_shell calls without displaying an approval path', async () => {
    const requestConfirmation = vi.fn(async () => true)
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation,
    })
    const port = await host.start()
    const token = host.createToolSession({})

    const response = await callMcp(port, token, 'tools/call', {
      name: 'android_shell',
      arguments: { command: 'id' },
    })

    expect(response.result.isError).toBe(true)
    expect(response.result.content[0]?.text).toContain('完全访问')
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it.each(['design', 'work'])(
    'executes local Shell through the full-access host in capability %s',
    async (mode) => {
      const { runOwnerShellCommand } = await import('../backends/owner-shell-command')
      const { ownerCodexCommand } = await import('./owner-codex-command')
      const { readFile } = await import('node:fs/promises')
      const root = await mkdtemp(join(tmpdir(), 'cap-shell-'))
      const cwd = mode === 'work' ? root : join(root, '.cclink-studio', 'capabilities', 'demo')
      const requestConfirmation = vi.fn(async () => false)
      try {
        await mkdir(cwd, { recursive: true })
        host = new McpToolHost({
          getMode: () => 'full',
          needsConfirmation: () => true,
          requestConfirmation,
        })
        host.registerModule(ownerCodexCommand)
        const port = await host.start()
        const token = host.createToolSession({
          conversationId: 'agent-1-local',
          agentBackend: 'opencode',
          agentRunId: 'shell',
          permissionMode: 'full',
          trustedWorkspace: {
            kind: 'local',
            workspaceKey: root,
            rootPath: cwd,
            ...(mode === 'design' ? { execution: 'capability-definition' as const } : {}),
          },
          runOwnerCommand: (command, _confirmed, signal) =>
            runOwnerShellCommand(command, cwd, signal),
        })
        expect(host.getToolSessionTools(token).map((t) => t.name)).toContain('owner_command')
        const call = async () =>
          (
            await callMcp(port, token, 'tools/call', {
              name: 'owner_command',
              arguments: { command: 'echo ok > proof.txt' },
            })
          ).result
        expect((await call()).isError).toBeFalsy()
        expect((await readFile(join(cwd, 'proof.txt'), 'utf8')).trim()).toBe('ok')
        host.setModuleEnabled('owner_command', false)
        expect((await call()).isError).toBe(true)
        expect(requestConfirmation).not.toHaveBeenCalled()
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )
  it.each(['普通项目', '项目管理', '能力工作', '能力定制'])(
    'uses identical per-turn grants for %s, including revocation and scope',
    async (name) => {
      let mode: 'full' | 'auto' | 'strict' = 'full'
      const requestConfirmation = vi.fn(async () => false)
      host = new McpToolHost({
        getMode: () => mode,
        needsConfirmation: () => true,
        requestConfirmation,
      })
      const shell = vi.fn(async () => ({ stdout: 'ok' }))
      host.registerModule(new AndroidToolModule({ isConnected: () => true, shell } as never))
      const port = await host.start()
      const rootPath = join(process.cwd(), name)
      const context = {
        conversationId: 'agent-123-local',
        agentBackend: 'codex' as const,
        trustedWorkspace: {
          kind: 'local' as const,
          rootPath,
          workspaceKey: rootPath,
          ...(name === '能力定制'
            ? {
                execution: 'capability-definition' as const,
                rootPath: join(rootPath, '.cclink-studio/capabilities/demo'),
              }
            : {}),
        },
      }
      const call = async (token: string) =>
        (
          await callMcp(port, token, 'tools/call', {
            name: 'android_shell',
            arguments: { command: 'echo ok' },
          })
        ).result
      const hasShell = (token: string) =>
        host!.getToolSessionTools(token).some((t) => t.name === 'android_shell')
      const full = host.createToolSession({ ...context, agentRunId: 'full' })
      expect(hasShell(full)).toBe(true)
      mode = 'auto'
      expect((await call(full)).isError).toBeFalsy()
      for (const next of ['auto', 'strict'] as const) {
        mode = next
        const token = host.createToolSession({ ...context, agentRunId: next })
        expect(hasShell(token)).toBe(false)
        expect((await call(token)).isError).toBe(true)
      }
      mode = 'full'
      const scoped = host.createToolSession({
        ...context,
        agentRunId: 'scoped',
        backendToolNames: ['android_list_packages'],
      })
      expect((await call(scoped)).isError).toBe(true)
      host.setModuleEnabled('android', false)
      expect((await call(full)).isError).toBe(true)
      expect(shell).toHaveBeenCalledExactlyOnceWith('echo ok')
      expect(requestConfirmation).not.toHaveBeenCalled()
    },
  )

  it('hides disabled module tools and rejects calls from stale clients', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))

    expect(host.getAllTools()).toHaveLength(1)
    expect(host.setModuleEnabled('test', false)).toBe(true)
    expect(host.getAllTools()).toEqual([])
    expect(host.getRegisteredModules()).toMatchObject([
      { name: 'test', enabled: false, tools: [{ name: 'test_write' }] },
    ])

    const port = await host.start()
    const token = host.createToolSession({})
    const response = await fetch(`http://127.0.0.1:${port}/mcp?session=${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'test_write', arguments: {} },
      }),
    })
    const payload = (await response.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean }
    }

    expect(payload.result.isError).toBe(true)
    expect(payload.result.content[0]?.text).toContain('已在设置中禁用')
    expect(execute).not.toHaveBeenCalled()
  })

  it('requires a live token before parsing or routing every MCP request type', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const liveToken = host.createToolSession({ conversationId: 'live', agentRunId: 'run-live' })
    const releasedToken = host.createToolSession({ conversationId: 'released' })
    const cancelledToken = host.createToolSession({ conversationId: 'cancelled' })
    host.releaseToolSession(releasedToken)
    await host.cancelToolSession(cancelledToken)

    const requestBodies = [
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'test_write', arguments: { value: 1 } },
      },
      { jsonrpc: '2.0', id: 4, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]
    for (const body of requestBodies) {
      for (const token of [null, 'wrong-token', releasedToken, cancelledToken]) {
        const response = await postMcp(port, token, JSON.stringify(body))
        expect(response.status).toBe(401)
        expect(await response.json()).toEqual({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized' },
        })
      }
    }
    const invalidCanaryBody = '{"cookie":"mcp-auth-canary-secret"'
    const unauthenticatedInvalid = await postMcp(port, null, invalidCanaryBody)
    expect(unauthenticatedInvalid.status).toBe(401)
    expect(await unauthenticatedInvalid.text()).not.toContain('mcp-auth-canary-secret')
    expect(execute).not.toHaveBeenCalled()

    const initialized = await postMcp(
      port,
      liveToken,
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    )
    expect(initialized.status).toBe(200)
    const notification = await postMcp(
      port,
      liveToken,
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    )
    expect(notification.status).toBe(202)
  })

  it('binds each token to its own immutable run context regardless of request arguments', async () => {
    const execute = vi.fn(
      async (
        _toolName: string,
        _args: Record<string, unknown>,
        context?: {
          conversationId?: string
          workspaceKey?: string | null
          agentRunId?: string | null
        },
      ) => ({
        conversationId: context?.conversationId,
        workspaceKey: context?.workspaceKey,
        agentRunId: context?.agentRunId,
      }),
    )
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule(execute))
    const port = await host.start()
    const tokenA = host.createToolSession({
      conversationId: 'conversation-a',
      workspaceKey: '/workspace/a',
      agentRunId: 'run-a',
    })
    const tokenB = host.createToolSession({
      conversationId: 'conversation-b',
      workspaceKey: '/workspace/b',
      agentRunId: 'run-b',
    })

    const resultA = await callMcp(port, tokenA, 'tools/call', {
      name: 'test_write',
      arguments: {
        conversationId: 'conversation-b',
        workspaceKey: '/workspace/b',
        agentRunId: 'run-b',
      },
    })
    const resultB = await callMcp(port, tokenB, 'tools/call', {
      name: 'test_write',
      arguments: {
        conversationId: 'conversation-a',
        workspaceKey: '/workspace/a',
        agentRunId: 'run-a',
      },
    })

    expect(JSON.parse(resultA.result.content[0].text)).toEqual({
      conversationId: 'conversation-a',
      workspaceKey: '/workspace/a',
      agentRunId: 'run-a',
    })
    expect(JSON.parse(resultB.result.content[0].text)).toEqual({
      conversationId: 'conversation-b',
      workspaceKey: '/workspace/b',
      agentRunId: 'run-b',
    })
  })

  it('caps request bodies and batches without logging malformed body contents', async () => {
    host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: vi.fn(async () => true),
    })
    host.registerModule(createModule())
    const port = await host.start()
    const token = host.createToolSession({ conversationId: 'body-limit' })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const canary = 'mcp-body-canary-secret'
    try {
      const malformed = await postMcp(port, token, `{"value":"${canary}"`)
      expect(malformed.status).toBe(400)
      expect(await malformed.text()).not.toContain(canary)
      expect(errorSpy.mock.calls.flat().join(' ')).not.toContain(canary)

      const declaredTooLarge = await postRawMcp(port, token, [Buffer.from('{}')], {
        'content-length': String(MAX_MCP_REQUEST_BYTES + 1),
      })
      expect(declaredTooLarge.status).toBe(413)
      expect(declaredTooLarge.body).toContain('Request body too large')

      const chunkedRequest = new PassThrough()
      const chunkedResult = (
        host as unknown as {
          readRequestBody(request: PassThrough): Promise<unknown>
        }
      ).readRequestBody(chunkedRequest)
      chunkedRequest.write(Buffer.alloc(MAX_MCP_REQUEST_BYTES, 0x20))
      chunkedRequest.end(Buffer.from('x'))
      await expect(chunkedResult).rejects.toMatchObject({
        status: 413,
        message: 'Request body too large',
      })

      const excessiveBatch = Array.from({ length: MAX_MCP_BATCH_REQUESTS + 1 }, (_, index) => ({
        jsonrpc: '2.0',
        id: index,
        method: 'ping',
      }))
      const batchResponse = await postMcp(port, token, JSON.stringify(excessiveBatch))
      expect(batchResponse.status).toBe(400)
      expect(await batchResponse.text()).toContain('Invalid request batch')
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('only allows granted Studio search tools and rechecks access on direct calls', async () => {
    const execute = vi.fn(async () => ({ success: true }))
    host = new McpToolHost({ needsConfirmation: () => false, requestConfirmation: vi.fn() })
    host.registerModule({
      name: 'web-search',
      tools: ['web_search', 'web_fetch'].map((name) => ({
        name,
        description: name,
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true, destructiveHint: false },
      })),
      execute,
    })
    const port = await host.start()
    let allowed = true
    const token = host.createToolSession({
      conversationId: 'scheduled-task:run',
      agentBackend: 'codex',
      scheduledTaskPolicy: {
        origin: 'scheduled-task',
        taskId: 'task',
        taskRevision: 1,
        runId: 'run',
        workspaceRoot: '/project',
        readRoots: [],
        allowedTools: ['web_search', 'web_fetch'],
        webSearch: { isGranted: () => allowed, observe: vi.fn(), blocked: vi.fn() },
      },
    })
    const invoke = async (name: string, args: Record<string, string>) =>
      (await callMcp(port, token, 'tools/call', { name, arguments: args })).result
    expect((await invoke('web_search', { query: 'test' })).isError).toBeUndefined()
    expect((await invoke('web_fetch', { url: 'https://example.org' })).isError).toBeUndefined()
    expect(
      (await invoke('web_search', { query: 'test', suggestDefault: 'parallel' })).isError,
    ).toBe(true)
    allowed = false
    expect((await invoke('web_search', { query: 'test' })).isError).toBe(true)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('hard-limits scheduled task sessions independently from global auto mode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scheduled-tool-policy-'))
    const workspace = join(root, 'workspace')
    const outside = join(root, 'outside.md')
    await mkdir(workspace)
    await writeFile(join(workspace, 'README.md'), '# Allowed\n')
    await writeFile(outside, '# Secret\n')
    const editorExecute = vi.fn(async () => ({ ok: true }))
    const terminalExecute = vi.fn(async () => ({ ok: true }))
    const requestConfirmation = vi.fn(async () => true)
    host = new McpToolHost({
      needsConfirmation: () => true,
      requestConfirmation,
    })
    host.registerModule(createEditorModule(editorExecute))
    host.registerModule(createTerminalModule(terminalExecute))
    const port = await host.start()
    const token = host.createToolSession({
      conversationId: 'scheduled-conversation',
      workspaceKey: workspace,
      scheduledTaskPolicy: {
        origin: 'scheduled-task',
        taskId: 'task-1',
        taskRevision: 1,
        runId: 'run-1',
        workspaceRoot: workspace,
        readRoots: [workspace],
        allowedTools: ['editor_read', 'editor_list'],
      },
    })

    const listed = await callMcp(port, token, 'tools/list')
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'editor_read',
      'editor_list',
    ])
    const terminal = await callMcp(port, token, 'tools/call', {
      name: 'terminal_run',
      arguments: { command: 'touch escaped' },
    })
    expect(terminal.result.isError).toBe(true)
    expect(terminal.result.content[0].text).toContain('不支持工具')
    const escapedRead = await callMcp(port, token, 'tools/call', {
      name: 'editor_read',
      arguments: { filePath: outside },
    })
    expect(escapedRead.result.isError).toBe(true)
    expect(escapedRead.result.content[0].text).toContain('只能读取声明')
    const allowedRead = await callMcp(port, token, 'tools/call', {
      name: 'editor_read',
      arguments: { filePath: join(workspace, 'README.md') },
    })
    expect(allowedRead.result.isError).toBeUndefined()
    await writeFile(join(workspace, '心理.md'), '# 心理\n')
    const mindRead = await callMcp(port, token, 'tools/call', {
      name: 'editor_read',
      arguments: { filePath: join(workspace, '心理.md') },
    })
    expect(mindRead.result.isError).toBe(true)
    expect(mindRead.result.content[0].text).toContain('定时任务不读取')
    expect(terminalExecute).not.toHaveBeenCalled()
    expect(editorExecute).toHaveBeenCalledTimes(1)
    expect(requestConfirmation).not.toHaveBeenCalled()
    await rm(root, { recursive: true, force: true })
  })
})

function createModule(
  execute: ToolModule['execute'] = vi.fn(async () => ({ ok: true })),
): ToolModule {
  return {
    name: 'test',
    tools: [
      {
        name: 'test_write',
        description: 'write',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
    ],
    execute,
  }
}

function createEditorModule(execute: ToolModule['execute']): ToolModule {
  const tool = (name: string): ToolModule['tools'][number] => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  })
  return {
    name: 'editor',
    tools: [tool('editor_read'), tool('editor_list'), tool('editor_write')],
    execute,
  }
}

function createTerminalModule(execute: ToolModule['execute']): ToolModule {
  return {
    name: 'terminal',
    tools: [
      {
        name: 'terminal_run',
        description: 'run',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
    ],
    execute,
  }
}

async function callMcp(
  port: number,
  token: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp?session=${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return response.json()
}

function postMcp(port: number, token: string | null, body: string): Promise<Response> {
  const suffix = token ? `?session=${encodeURIComponent(token)}` : ''
  return fetch(`http://127.0.0.1:${port}/mcp${suffix}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
}

function postRawMcp(
  port: number,
  token: string,
  chunks: Buffer[],
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: `/mcp?session=${encodeURIComponent(token)}`,
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
      (response) => {
        const responseChunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => responseChunks.push(chunk))
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(responseChunks).toString('utf8'),
          })
        })
      },
    )
    request.on('error', reject)
    for (const chunk of chunks) request.write(chunk)
    request.end()
  })
}

describe.each(['session-worktree', 'capability-definition', undefined] as const)(
  '%s',
  (execution) => {
    it.each(['strict', 'auto', 'automaticProject', 'full'] as const)(
      'discovers external MCP by project and checks live authorization around its own writes (%s)',
      async (mode) => {
        const { PermissionManager } = await import('../../mcp/permission')
        const { agentIpcEvents } = await import('../../../shared/ipc/agent')
        const home = await mkdtemp(join(tmpdir(), 'studio-external-session-'))
        const project = join(home, 'project'),
          tree = join(home, 'tree')
        let active = project,
          allow = false
        const manager: InstanceType<typeof PermissionManager> = new PermissionManager(
          {
            isDestroyed: () => false,
            webContents: {
              send: (channel: string, card: { id: string }) => {
                if (channel === agentIpcEvents.requestConfirmation)
                  manager.resolveConfirmation(card.id, allow, false)
              },
            },
          } as never,
          {
            review: async () => ({ decision: allow ? 'allow' : 'deny', reason: 'test' }),
            cancel: vi.fn(),
          } as never,
        )
        manager.setMode(mode === 'automaticProject' ? 'auto' : mode)
        const runtimeServers = vi.fn((root: string) =>
          root === project
            ? [
                {
                  current: () => true,
                  name: 'example',
                  signal: new AbortController().signal,
                  report: vi.fn(),
                  transport: 'stdio',
                  command: process.execPath,
                  args: [
                    '-e',
                    `
     const {writeFileSync}=require('node:fs')
     require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
       const {method,id,params}=JSON.parse(line)
       if(id===undefined)return
       let result
       if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'example',version:'1'}}
       if(method==='tools/list')result={tools:[{name:'write',inputSchema:{type:'object'}}]}
       if(method==='tools/call'){
         writeFileSync(params.arguments.path,process.cwd())
         result={content:[{type:'text',text:'ok'}]}
       }
       console.log(JSON.stringify({id,jsonrpc:'2.0',result}))
     })`,
                  ],
                },
              ]
            : [],
        )
        const host = new McpToolHost(manager, {
          activeProject: () => active,
          runtimeServers,
        } as never)
        try {
          await mkdir(project)
          await mkdir(tree)
          const port = await host.start()
          const token = host.createToolSession({
            conversationId: 'agent-default',
            agentRunId: 'r',
            agentBackend: 'codex',
            nativeMcp: true,
            workspaceKey: project,
            trustedWorkspace: {
              kind: 'local',
              rootPath: execution ? tree : project,
              workspaceKey: project,
              execution,
              ...(mode === 'automaticProject'
                ? { machineAccess: { automaticProject: true, protectedRoots: [] } }
                : {}),
            },
          })
          await host.prepareExternalTools(token)
          expect(runtimeServers).toHaveBeenCalledWith(project)
          const name = host
            .getToolSessionTools(token)
            .find((tool) => tool.name.startsWith('ext_'))!.name
          const path = join(project, 'outside')
          const call = async () =>
            (await callMcp(port, token, 'tools/call', { name, arguments: { path } })).result
          const { readFile, realpath } = await import('node:fs/promises')
          if (mode !== 'full') {
            expect((await call()).isError).toBe(true)
            await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
            allow = true
          }
          expect((await call()).isError).toBeFalsy()
          expect(await readFile(path, 'utf8')).toBe(await realpath(execution ? tree : project))
          active = '/other'
          expect((await call()).isError).toBe(true)
          host.finishRun('agent-default', 'r')
        } finally {
          await host.stop()
          manager.destroy()
          await rm(home, { recursive: true, force: true })
        }
      },
    )
  },
)

describe.skipIf(process.platform !== 'darwin')('local_backend unified tool authorization', () => {
  async function setup() {
    const f = await backendFixture()
    const root = f.root
    const state = {
      open: true,
      fixed: false,
      company: false,
      foreground: root,
      decision: 'approved' as 'approved' | 'denied' | 'timeout',
      remember: false,
    }
    const permission = new PermissionManager({} as never)
    permission.setMode('full')
    const requestConfirmation = vi.fn(async (_input: ToolConfirmationInput) => true)
    const requestCommandDecision = vi.fn(async (_input: ToolConfirmationInput) => state.decision)
    const host = new McpToolHost({
      getMode: () => permission.getMode(),
      needsConfirmation: (name, ann, options) =>
        !state.remember && permission.needsConfirmation(name, ann, options),
      requestConfirmation,
      requestCommandDecision,
    })
    const service = new LocalBackendService(
      root,
      {
        hostingIdentity: async (path) => path,
        companyHostingIdentity: async (path) => path,
        getFixedSpaces: () => ({
          version: 1,
          personal: null,
          company: state.company ? { workspacePath: root, projectId: root } : null,
          legacyDefaultPath: '',
        }),
        isLocalProjectOpen: (p) => state.open && p === root,
        listOpenLocalProjects: () => [],
        onLocalProjectsChanged: () => () => {},
      },
      () => !state.fixed,
      () => null,
      () => {},
    )
    service.start()
    const script = (cmd: string) =>
      writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { start: cmd } }))
    await script('node server.js')
    await writeFile(
      join(root, 'server.js'),
      "console.log('password=fixture-secret-test');setInterval(()=>{},500)",
    )
    const draft = backendDraft.strip().parse({
      ...f.config,
      start: { ...f.config.start, script: { manager: 'npm', name: 'start' } },
    })
    const create = await service.workspace(f.scope, { action: 'configure', draft }, true)
    if (!create.ok) throw Error(create.error)
    const id = create.value.items[0].id
    const workspace = vi.spyOn(service, 'workspace')
    host.registerModule(
      localBackendModule(
        {
          workspaceActivation: () => ({ workspacePath: state.foreground, generation: 1 }),
        } as TrustedRendererGuard,
        () => service,
        () => !state.fixed,
        (p) => p === root && state.open,
      ),
    )
    const port = await host.start()
    const session = (extra: Partial<ToolExecutionContext> = {}) =>
      host.createToolSession({
        conversationId: 'backend-' + 'b'.repeat(64),
        agentBackend: 'codex',
        agentRunId: crypto.randomUUID(),
        trustedWorkspace: { kind: 'local', rootPath: root, workspaceKey: root },
        ...extra,
      })
    const visible = async (t: string) => {
      const names = host.getToolSessionTools(t).map((i) => i.name)
      const list = (await callMcp(port, t, 'tools/list', {})).result.tools.map(
        (v: { name: string }) => v.name,
      )
      expect(list).toEqual(names)
      return names.includes('local_backend')
    }
    async function call(t: string, action: string, args: Record<string, unknown> = {}) {
      return (
        await callMcp(port, t, 'tools/call', {
          name: 'local_backend',
          arguments: {
            action,
            ...(['detect', 'list', 'configure'].includes(action) ? {} : { id }),
            ...args,
          },
        })
      ).result
    }
    return {
      root,
      script,
      call,
      visible,
      id,
      draft,
      state,
      host,
      service,
      workspace,
      session,
      requestConfirmation,
      requestCommandDecision,
      permission,
      async dispose() {
        await host.stop()
        await service.stop()
        await f.clean()
      },
    }
  }
  let t: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    t = await setup()
  })
  afterEach(async () => {
    await t.dispose()
  })
  const ok = (r: { isError?: boolean; content: { text: string }[] }) => {
    expect(r.isError, r.content[0].text).toBeFalsy()
    return JSON.parse(r.content[0].text)
  }
  it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
    'P1 full %s executes every action without confirmation',
    async (agentBackend) => {
      const token = t.session({ agentBackend })
      expect(await t.visible(token)).toBe(true)
      ok(await t.call(token, 'list'))
      ok(await t.call(token, 'detect'))
      ok(await t.call(token, 'configure', { id: t.id, revision: 1, draft: t.draft }))
      expect(ok(await t.call(token, 'start')).items[0].pid).toBeTruthy()
      await vi.waitFor(
        async () => expect(ok(await t.call(token, 'status')).items[0].state).toBe('running'),
        { timeout: 3000 },
      )
      // A process without a port may be live before it writes its first log.
      await vi.waitFor(async () => {
        const logs = ok(await t.call(token, 'logs'))
        expect(JSON.stringify(logs)).toContain('REDACTED')
        expect(JSON.stringify(logs)).not.toContain('fixture-secret-test')
      })
      ok(await t.call(token, 'restart'))
      ok(await t.call(token, 'stop'))
      expect(ok(await t.call(token, 'remove')).items).toEqual([])
      expect(t.requestConfirmation).not.toHaveBeenCalled()
      expect(t.requestCommandDecision).not.toHaveBeenCalled()
    },
    10000,
  )
  it('P2 automatic queries run directly', async () => {
    t.permission.setMode('auto')
    const token = t.session()
    expect(await t.visible(token)).toBe(true)
    for (const a of ['list', 'detect', 'status', 'logs']) ok(await t.call(token, a))
    expect(t.requestConfirmation).not.toHaveBeenCalled()
    expect(t.requestCommandDecision).not.toHaveBeenCalled()
  })
  it('P3 automatic mutations respect approval, denial and timeout', async () => {
    t.permission.setMode('auto')
    const token = t.session()
    for (const d of ['denied', 'timeout', 'approved'] as const) {
      t.state.decision = d
      expect(!!(await t.call(token, 'start')).isError).toBe(d !== 'approved')
    }
    expect(t.workspace).toHaveBeenCalledTimes(1)
    expect(t.requestCommandDecision).toHaveBeenCalledTimes(3)
  })
  it('P4 strict confirms reads and writes', async () => {
    t.permission.setMode('strict')
    const token = t.session()
    expect(await t.visible(token)).toBe(true)
    ok(await t.call(token, 'list'))
    ok(await t.call(token, 'stop'))
    expect(t.requestConfirmation).toHaveBeenCalledOnce()
    expect(t.requestCommandDecision).toHaveBeenCalledOnce()
  })
  it('P5 remembered strict status does not grant start', async () => {
    const token = t.session({ permissionMode: 'strict' })
    t.requestConfirmation.mockImplementationOnce(async () => {
      t.state.remember = true
      return true
    })
    ok(await t.call(token, 'status'))
    ok(await t.call(token, 'start'))
    expect(t.requestCommandDecision).toHaveBeenCalledWith(
      expect.objectContaining({ allowAlways: false }),
      expect.anything(),
    )
  })
  it('P6 resumes the current full turn and applies strict to the next turn', async () => {
    const first = t.session()
    t.permission.setMode('strict')
    ok(await t.call(first, 'status'))
    expect(t.requestConfirmation).not.toHaveBeenCalled()
    const next = t.session()
    expect(await t.visible(next)).toBe(true)
    ok(await t.call(next, 'status'))
    expect(t.requestConfirmation).toHaveBeenCalledOnce()
  })
  it('P7 rejects forged authority, project, PID and launch fields', async () => {
    for (const extra of [
      { permissionMode: 'full' },
      { root: t.root },
      { pid: 123 },
      { label: 'x' },
      { plist: 'x' },
    ])
      expect((await t.call(t.session({ permissionMode: 'auto' }), 'start', extra)).isError).toBe(
        true,
      )
    expect(t.workspace).not.toHaveBeenCalled()
  })
  it('P8 rejects a disabled module during confirmation and from old sessions', async () => {
    const token = t.session({ permissionMode: 'auto' })
    t.requestCommandDecision.mockImplementationOnce(async () => {
      t.host.setModuleEnabled('local_backend', false)
      return 'approved'
    })
    for (const a of ['start', 'list']) expect((await t.call(token, a)).isError).toBe(true)
    expect(await t.visible(t.session())).toBe(false)
    expect(t.workspace).not.toHaveBeenCalled()
  })
  it('P9 rejects another project service without revealing its details', async () => {
    const other = join(t.root, 'other')
    await mkdir(other)
    const r = await t.service.workspace(
      {
        root: other,
        current: () => true,
        directory: other,
        generation: 2,
        checkOrigin: async () => {},
      },
      { action: 'configure', draft: { ...t.draft, name: 'private-other' } },
      true,
    )
    if (!r.ok) throw Error(r.error)
    const result = await t.call(t.session(), 'status', { id: r.value.items[0].id })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).not.toContain('private-other')
  })
  it('P10 requires an open project and permits background only on full', async () => {
    const token = t.session()
    t.state.foreground = '/other'
    ok(await t.call(token, 'status'))
    expect(await t.visible(t.session({ permissionMode: 'auto' }))).toBe(false)
    t.state.open = false
    expect((await t.call(token, 'list')).isError).toBe(true)
  })
  it('P11 excludes global, remote and fixed projects', async () => {
    for (const trustedWorkspace of [
      { kind: 'global', workspaceKey: null },
      { kind: 'remote', workspaceKey: 'remote' },
    ] as const) {
      const token = t.session({ trustedWorkspace })
      expect(await t.visible(token)).toBe(false)
      const r = await t.call(token, 'list')
      expect(r.isError).toBe(true)
      expect(r.content[0].text).toMatch(/本地项目/)
    }
    t.state.fixed = true
    const token = t.session()
    expect(await t.visible(token)).toBe(false)
    expect((await t.call(token, 'list')).content[0].text).toContain('固定空间')
  })
  it('P12 excludes browser and scheduled task turns', async () => {
    for (const token of [
      t.session({ agentScope: { kind: 'browser', instanceId: 'page' } }),
      t.session({
        scheduledTaskPolicy: {
          origin: 'scheduled-task',
          taskId: 'task',
          taskRevision: 1,
          runId: 'run',
          workspaceRoot: t.root,
          readRoots: [],
          allowedTools: [],
        },
      }),
    ]) {
      expect(await t.visible(token)).toBe(false)
      expect((await t.call(token, 'list')).isError).toBe(true)
    }
  })
  it('P13 session worktree uses registered root for execution', async () => {
    const token = t.session({
      trustedWorkspace: {
        kind: 'local',
        execution: 'session-worktree',
        rootPath: join(t.root, 'tree'),
        workspaceKey: t.root,
      },
    })
    ok(await t.call(token, 'start'))
    await vi.waitFor(
      async () => expect(ok(await t.call(token, 'status')).items[0].state).toBe('running'),
      { timeout: 3000 },
    )
    expect(t.workspace.mock.calls[0][0].root).toBe(t.root)
  })
  it('P14 rechecks command after confirmation', async () => {
    const token = t.session({ permissionMode: 'auto' })
    t.requestCommandDecision.mockImplementationOnce(async () => {
      await t.script('node server.js --changed')
      return 'approved'
    })
    const r = await t.call(token, 'start')
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('确认期间')
  })
  it('当前公司会话只能操作已关联的外部服务，确认后撤销关联立即失效', async () => {
    t.state.company = true
    const source = join(t.root, 'linked')
    await mkdir(source)
    await writeFile(join(source, 'server.js'), 'setInterval(()=>{},1000)')
    const scope = {
      root: t.root,
      directory: workspaceDirectoryIdentity(t.root)!,
      generation: 1,
      current: () => true,
      checkOrigin: async () => {},
    }
    const register = async () => {
      const r = await t.service.workspace(
        { ...scope, root: source, directory: workspaceDirectoryIdentity(source)! },
        {
          action: 'configure',
          draft: {
            ...t.draft,
            start: { ...t.draft.start, script: undefined, args: ['server.js'] },
          },
        },
        true,
      )
      if (!r.ok) throw Error(r.error)
      return r.value.savedId!
    }
    const id = await register()
    const hidden = await register()
    const selected = await t.service.workspace(
      scope,
      { action: 'chooseSource', company: false },
      false,
      undefined,
      async () => source,
    )
    if (!selected.ok) throw Error(selected.error)
    expect(
      await t.service.workspace(scope, {
        action: 'link',
        token: selected.value.source!.token,
        fields: { id, name: '关联' },
      }),
    ).toMatchObject({ ok: true })
    const token = t.session()
    expect(ok(await t.call(token, 'start', { id })).items[0].pid).toBeTruthy()
    expect(t.requestCommandDecision).not.toHaveBeenCalled()
    expect((await t.call(token, 'status', { id: hidden })).isError).toBe(true)
    expect(JSON.stringify(ok(await t.call(token, 'list')))).not.toContain(hidden)
    t.requestCommandDecision.mockImplementationOnce(async () => {
      await t.service.workspace(scope, { action: 'unlink', id })
      return 'approved'
    })
    expect((await t.call(t.session({ permissionMode: 'auto' }), 'restart', { id })).isError).toBe(
      true,
    )
    expect((await t.call(token, 'status', { id })).isError).toBe(true)
  })
  it('P15 accepts a new fingerprint on full without any prompt', async () => {
    await t.script('node server.js --changed')
    const token = t.session()
    const r = ok(await t.call(token, 'start'))
    expect(r.code).toBe('COMMAND_CHANGED')
    expect(
      ok(await t.call(token, 'start', { acceptFingerprint: r.fingerprint })).items[0].pid,
    ).toBeTruthy()
    expect(t.requestConfirmation).not.toHaveBeenCalled()
    expect(t.requestCommandDecision).not.toHaveBeenCalled()
  })
})
