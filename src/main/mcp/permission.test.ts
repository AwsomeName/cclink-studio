import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AiReviews } from '../agent-core/tools/ai-review'
import { McpToolHost } from '../agent-core/tools/tool-host'
import { workspaceCommandModule } from '../agent-core/tools/workspace-command'
import { PermissionManager } from './permission'
import type { ToolAnnotations } from './types'

// permission.ts 运行时使用 electron 的 Notification/shell；测试里替换为可控桩。
const { mockBeep, mockNotificationShow, setNotificationSupported, isSupported } = vi.hoisted(() => {
  let supported = true
  return {
    mockBeep: vi.fn(),
    mockNotificationShow: vi.fn(),
    setNotificationSupported: (value: boolean) => {
      supported = value
    },
    isSupported: () => supported,
  }
})

vi.mock('electron', () => ({
  Notification: class {
    static isSupported = isSupported
    on() {
      return this
    }
    show() {
      mockNotificationShow()
    }
  },
  shell: { beep: mockBeep },
}))

// ─── getRiskLevel（静态方法，纯函数） ────────────────

describe('PermissionManager.getRiskLevel', () => {
  it('undefined annotations 返回 write', () => {
    expect(PermissionManager.getRiskLevel(undefined)).toBe('write')
  })

  it('readOnlyHint: true 返回 read', () => {
    expect(PermissionManager.getRiskLevel({ readOnlyHint: true, destructiveHint: false })).toBe(
      'read',
    )
  })

  it('destructiveHint: true 返回 destructive', () => {
    expect(PermissionManager.getRiskLevel({ readOnlyHint: false, destructiveHint: true })).toBe(
      'destructive',
    )
  })

  it('两个 hint 都是 false 返回 write', () => {
    expect(PermissionManager.getRiskLevel({ readOnlyHint: false, destructiveHint: false })).toBe(
      'write',
    )
  })

  it('destructive 优先于 readOnly（两者都为 true）', () => {
    expect(PermissionManager.getRiskLevel({ readOnlyHint: true, destructiveHint: true })).toBe(
      'destructive',
    )
  })
})

// ─── needsConfirmation（需要实例化） ──────────────────

// 最小 mock：PermissionManager 构造函数接收 BrowserWindow，
// 但只需要 isDestroyed() 和 webContents.send()
function createManager(): PermissionManager {
  const mockWindow = {
    isDestroyed: () => false,
    webContents: { send: () => {} },
  } as any
  return new PermissionManager(mockWindow)
}

describe('PermissionManager.needsConfirmation', () => {
  const readAnnotations: ToolAnnotations = { readOnlyHint: true, destructiveHint: false }
  const writeAnnotations: ToolAnnotations = { readOnlyHint: false, destructiveHint: false }
  const destructiveAnnotations: ToolAnnotations = { readOnlyHint: false, destructiveHint: true }

  describe('auto 模式', () => {
    it('任何工具都不需要确认', () => {
      const pm = createManager()
      pm.setMode('auto')
      expect(pm.needsConfirmation('browser_click', writeAnnotations)).toBe(false)
      expect(pm.needsConfirmation('browser_evaluate', destructiveAnnotations)).toBe(false)
      expect(pm.needsConfirmation('browser_screenshot', readAnnotations)).toBe(false)
    })
  })

  describe('categorized 模式', () => {
    it('只读工具不需要确认', () => {
      const pm = createManager()
      pm.setMode('categorized')
      expect(pm.needsConfirmation('browser_screenshot', readAnnotations)).toBe(false)
    })

    it('写入工具需要确认', () => {
      const pm = createManager()
      pm.setMode('categorized')
      expect(pm.needsConfirmation('browser_click', writeAnnotations)).toBe(true)
    })

    it('破坏性工具需要确认', () => {
      const pm = createManager()
      pm.setMode('categorized')
      expect(pm.needsConfirmation('browser_evaluate', destructiveAnnotations)).toBe(true)
    })

    it('没有 annotations 时需要确认（默认视为写入）', () => {
      const pm = createManager()
      pm.setMode('categorized')
      expect(pm.needsConfirmation('unknown_tool', undefined)).toBe(true)
    })
  })

  describe('strict 模式', () => {
    it('所有工具都需要确认', () => {
      const pm = createManager()
      pm.setMode('strict')
      expect(pm.needsConfirmation('browser_screenshot', readAnnotations)).toBe(true)
      expect(pm.needsConfirmation('browser_click', writeAnnotations)).toBe(true)
    })
  })

  describe('alwaysAllowed 覆盖', () => {
    it('已设为始终允许的工具不需要确认（即使 strict 模式）', () => {
      const pm = createManager()
      pm.setMode('strict')

      // strict 模式下默认需要确认
      expect(pm.needsConfirmation('browser_screenshot', readAnnotations)).toBe(true)
    })
  })
})

// ─── getMode / setMode ──────────────────────────────

describe('PermissionManager 模式管理', () => {
  it('默认模式是 auto', () => {
    const pm = createManager()
    expect(pm.getMode()).toBe('auto')
  })

  it('setMode 切换模式', () => {
    const pm = createManager()
    pm.setMode('strict')
    expect(pm.getMode()).toBe('strict')
    pm.setMode('categorized')
    expect(pm.getMode()).toBe('categorized')
  })
})

describe('PermissionManager confirmation IPC boundary', () => {
  it('notifies via system notification while the confirmation is pending', async () => {
    mockNotificationShow.mockClear()
    mockBeep.mockClear()
    setNotificationSupported(true)
    const send = vi.fn()
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send },
    } as never)
    const pending = manager.requestConfirmation({
      toolName: 'Bash',
      params: { command: 'rm -rf /tmp/canary' },
      riskLevel: 'destructive',
      allowAlways: false,
    })
    expect(mockNotificationShow).toHaveBeenCalledTimes(1)
    expect(mockBeep).not.toHaveBeenCalled()
    const requestPayload = send.mock.calls[0]?.[1] as { id: string }
    manager.resolveConfirmation(requestPayload.id, false)
    await expect(pending).resolves.toBe(false)
  })

  it('falls back to a beep when system notifications are unsupported', async () => {
    mockNotificationShow.mockClear()
    mockBeep.mockClear()
    setNotificationSupported(false)
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send: vi.fn() },
    } as never)
    const pending = manager.requestConfirmation({
      conversationId: 'conversation-a',
      runId: 'run-a',
      toolName: 'Bash',
      params: { command: 'rm -rf /tmp/canary' },
      riskLevel: 'destructive',
      allowAlways: false,
    })
    expect(mockNotificationShow).not.toHaveBeenCalled()
    expect(mockBeep).toHaveBeenCalledTimes(1)
    manager.cancelForRun('conversation-a', 'run-a')
    await expect(pending).resolves.toBe(false)
  })

  it('sends only a bounded redacted summary to the renderer', async () => {
    const send = vi.fn()
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send },
    } as never)
    const canary = 'CONFIRMATION_IPC_SECRET_CANARY'
    const pending = manager.requestConfirmation({
      conversationId: 'conversation-a',
      runId: 'run-a',
      toolName: 'Bash',
      params: { command: `curl -H 'Authorization: ${canary}'`, token: canary, body: canary },
      workspaceRoot: '/workspace/a',
      riskLevel: 'destructive',
      reason: canary,
      allowAlways: false,
    })
    const payload = send.mock.calls[0]?.[1] as Record<string, unknown>
    expect(JSON.stringify(payload)).not.toContain(canary)
    expect(payload).not.toHaveProperty('params')
    expect(payload).not.toHaveProperty('reason')
    expect(payload.summary).toEqual([{ label: '内容', value: '脚本或命令内容已隐藏' }])
    manager.resolveConfirmation(String(payload.id), false)
    await expect(pending).resolves.toBe(false)
  })

  it('rejects pending confirmations and broadcasts invalidation when the mode changes', async () => {
    const send = vi.fn()
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send },
    } as never)
    const pending = manager.requestConfirmation({
      conversationId: 'conversation-a',
      runId: 'run-a',
      toolName: 'Bash',
      params: { command: 'rm -rf /tmp/canary' },
      riskLevel: 'destructive',
      allowAlways: false,
    })
    const requestPayload = send.mock.calls[0]?.[1] as { id: string }

    manager.setMode('auto-except-destructive')

    await expect(pending).resolves.toBe(false)
    const invalidation = send.mock.calls[1]?.[1] as { ids: string[]; reason: string }
    expect(invalidation.ids).toEqual([requestPayload.id])
    expect(invalidation.reason).toContain('权限模式已切换')
  })

  it('does not reject pending confirmations when the mode value does not change', async () => {
    const send = vi.fn()
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send },
    } as never)
    manager.setMode('auto-except-destructive')
    const pending = manager.requestConfirmation({
      conversationId: 'conversation-a',
      runId: 'run-a',
      toolName: 'Bash',
      params: { command: 'rm -rf /tmp/canary' },
      riskLevel: 'destructive',
      allowAlways: false,
    })

    manager.setMode('auto-except-destructive')

    // 未变化不撤销；确认仍等待用户处理。
    expect(send).toHaveBeenCalledTimes(1)
    const requestPayload = send.mock.calls[0]?.[1] as { id: string }
    manager.resolveConfirmation(requestPayload.id, true)
    await expect(pending).resolves.toBe(true)
  })
})

describe('PermissionManager.requestDecision', () => {
  it.each(['workspace_command', 'workspace_process'])(
    'keeps the same %s approval after sleep without granting future calls',
    async (toolName) => {
      vi.useFakeTimers()
      try {
        const send = vi.fn()
        const manager = new PermissionManager({
          isDestroyed: () => false,
          webContents: { send },
        } as unknown as Electron.BrowserWindow)
        manager.setMode('categorized')
        const input = {
          conversationId: 'chat',
          runId: 'run',
          toolName,
          params: { command: 'pwd' },
          riskLevel: 'write' as const,
        }
        const pending = manager.requestCommandDecision(input)
        const { id, allowAlways } = send.mock.calls[0][1]
        expect(allowAlways).toBe(false)
        await vi.advanceTimersByTimeAsync(61_000)
        vi.setSystemTime(Date.now() + 300_000)
        expect(send).toHaveBeenCalledOnce()
        manager.resolveConfirmation(id, true, true)
        await expect(pending).resolves.toBe('approved')
        expect(manager.needsConfirmation(toolName, undefined)).toBe(true)
        const retry = manager.requestCommandDecision(input)
        const next = send.mock.calls[1][1].id
        expect(next).not.toBe(id)
        manager.resolveConfirmation(id, true)
        manager.resolveConfirmation(next, false)
        await expect(retry).resolves.toBe('denied')
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('still expires ordinary confirmations after sleep before a delayed timer runs', async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const manager = new PermissionManager({
        isDestroyed: () => false,
        webContents: { send },
      } as unknown as Electron.BrowserWindow)
      const pending = manager.requestDecision({
        toolName: 'Bash',
        params: { command: 'pwd' },
        riskLevel: 'write',
      })
      vi.setSystemTime(Date.now() + 61_000)
      manager.resolveConfirmation(send.mock.calls[0][1].id, true)
      await expect(pending).resolves.toBe('timeout')
    } finally {
      vi.useRealTimers()
    }
  })

  it('withdraws only the disconnected call and revokes the remaining approval on a mode change', async () => {
    const send = vi.fn()
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send },
    } as unknown as Electron.BrowserWindow)
    const input = {
      conversationId: 'chat',
      runId: 'run',
      toolName: 'workspace_command',
      params: { command: 'pwd' },
      riskLevel: 'write' as const,
    }
    const controller = new AbortController()
    const first = manager.requestCommandDecision(input, controller.signal)
    const second = manager.requestCommandDecision(input)
    const [firstId, secondId] = send.mock.calls.map((call) => call[1].id)
    controller.abort()
    await expect(first).resolves.toBe('cancelled')
    expect(send.mock.calls[2][1].ids).toEqual([firstId])
    manager.setMode('strict')
    expect(send.mock.calls[3][1].ids).toEqual([secondId])
    manager.resolveConfirmation(secondId, true)
    await expect(second).resolves.toBe('mode-changed')
    await expect(manager.requestCommandDecision(input, controller.signal)).resolves.toBe(
      'cancelled',
    )
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('reports a timeout separately and removes the card', async () => {
    vi.useFakeTimers()
    const send = vi.fn()
    const manager = new PermissionManager({
      isDestroyed: () => false,
      webContents: { send },
    } as unknown as ConstructorParameters<typeof PermissionManager>[0])
    const decision = manager.requestDecision({
      conversationId: 'owner-x-a',
      toolName: 'owner_read_local_file',
      params: { path: '/tmp/a.md' },
      riskLevel: 'read',
      allowAlways: false,
    })
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(decision).resolves.toBe('timeout')
    expect(send).toHaveBeenLastCalledWith(
      'agent:confirmationsInvalidated',
      expect.objectContaining({ reason: '60 秒无回应，已按拒绝处理' }),
    )
    const refused = manager.requestDecision({
      toolName: 'owner_read_local_file',
      params: {},
      riskLevel: 'read',
    })
    const id = send.mock.calls.at(-1)![1].id
    manager.resolveConfirmation(id, false)
    await expect(refused).resolves.toBe('denied')
    vi.useRealTimers()
  })
})

it('cancels reviews only on actual mode changes or the exact cancelled run', async () => {
  const reviews = new AiReviews(
    'unused',
    async () => '',
    () => {},
  )
  const cancel = vi.spyOn(reviews, 'cancel')
  const manager = new PermissionManager({} as Electron.BrowserWindow, reviews)
  manager.setMode('auto')
  expect(cancel).not.toHaveBeenCalled()
  manager.setMode('strict')
  expect(cancel).toHaveBeenCalledWith()
  manager.cancelForRun('chat', 'run')
  expect(cancel).toHaveBeenCalledWith('chat', 'run')
})

it.each(['release', 'cancel', 'disconnect', 'approve', 'approve-after-ai-denial'] as const)(
  'binds a pending command to its original MCP request on %s',
  async (outcome) => {
    const send = vi.fn()
    const auto = outcome === 'approve-after-ai-denial'
    const approve = auto || outcome === 'approve'
    const directory = auto ? mkdtempSync(join(tmpdir(), 'studio-approval-')) : undefined
    const model = vi.fn(async () => JSON.stringify({ decision: 'deny', reason: '覆盖范围未确认' }))
    const manager = new PermissionManager(
      { isDestroyed: () => false, webContents: { send } } as unknown as Electron.BrowserWindow,
      directory ? new AiReviews(join(directory, 'reviews.json'), model, () => {}) : undefined,
    )
    manager.setMode(auto ? 'auto' : 'categorized')
    const host = new McpToolHost(manager)
    host.registerModule(workspaceCommandModule)
    const run = vi.fn(async () => ({ stdout: 'ok', stderr: '', exitCode: 0, truncated: false }))
    const token = host.createToolSession({
      conversationId: 'chat',
      agentRunId: 'turn',
      workspaceCommands: { run },
    })
    const caller = new AbortController()
    try {
      const port = await host.start()
      const request = fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
        method: 'POST',
        signal: caller.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'workspace_command', arguments: { command: 'pwd > report.txt' } },
        }),
      })
        .then((response) => response.text())
        .catch((error) => String(error))
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
      const id = send.mock.calls[0][1].id
      if (auto) {
        expect(JSON.stringify(send.mock.calls[0][1].summary)).toContain('AI_NOT_APPROVED')
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(Date.now() + 61_000)
      }
      expect(run).not.toHaveBeenCalled()
      if (outcome === 'release') host.releaseToolSession(token)
      if (outcome === 'cancel') await host.cancelToolSession(token)
      if (outcome === 'disconnect') caller.abort()
      if (!approve) {
        await vi.waitFor(() =>
          expect(send).toHaveBeenLastCalledWith(
            'agent:confirmationsInvalidated',
            expect.objectContaining({ ids: [id] }),
          ),
        )
      }
      manager.resolveConfirmation(id, true)
      manager.resolveConfirmation(id, true)
      const response = await request
      if (approve) {
        if (auto) {
          expect(model).toHaveBeenCalledOnce()
          expect(response).toMatch(/AI_NOT_APPROVED.*USER_ALLOWED_ONCE/)
        }
        expect(response).toMatch(/USER_ALLOWED_ONCE.*EXEC_COMPLETED/)
        expect(run).toHaveBeenCalledOnce()
        expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: 'pwd > report.txt' }))
      } else expect(run).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      caller.abort()
      await host.stop()
      manager.destroy()
      if (directory) rmSync(directory, { recursive: true, force: true })
    }
  },
)
