// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AgentPanelViewModel } from '../../components/agent-panel/agent-panel-view'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { CodexHostAgentPanel } from './CodexHostAgentPanel'
import { useCodexHostSessionStore } from './codexhost-session-store'

let model: AgentPanelViewModel
vi.mock('../../components/agent-panel/agent-panel-view', () => ({
  AgentPanelView: (props: { model: AgentPanelViewModel }) => {
    model = props.model
    return null
  },
}))
vi.mock('./codexhost-session-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))
it('routes the selected AI, machine consent, follow-up, stop and session switching through CodexHost', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'mac',
    workspaceId: '/w',
    path: '/w',
  }
  const session = {
    id: 's',
    machineId: 'mac',
    workspacePath: '/w',
    harness: 'cursor-cli',
    harnessName: 'Cursor CLI',
    title: 'hello',
    createdAt: 1,
    updatedAt: 1,
  }
  let enabled = false
  let created = false
  let running = false
  const ok = (value: unknown) => ({ success: true, value })
  let failProbe: (() => void) | undefined
  let firstProbe = true
  const api = {
    listSessions: vi.fn(async ({ probeHarnesses }: { probeHarnesses?: boolean }) => {
      if (probeHarnesses && firstProbe) {
        firstProbe = false
        return new Promise((resolve) => {
          failProbe = () => resolve({ success: false, error: { message: '读取失败' } })
        })
      }
      return ok({
        machineName: 'Mac',
        chatEnabled: enabled,
        link: 'online',
        sessions: created ? [session] : [],
        harnesses: [
          { id: 'codex', name: 'Codex', ready: true, verified: true },
          { id: 'cursor-cli', name: 'Cursor CLI', ready: true, verified: false },
        ],
      })
    }),
    setChatEnabled: vi.fn(async () => {
      enabled = true
      return ok(null)
    }),
    createSession: vi.fn(async () => {
      created = true
      return ok(session)
    }),
    readSession: vi.fn(async () =>
      ok({ session, turns: [], interactions: [], activeTurnId: running ? 'turn' : undefined }),
    ),
    sendMessage: vi.fn(async () => {
      running = true
      return ok(null)
    }),
    interrupt: vi.fn(async () => {
      running = false
      return ok(null)
    }),
  }
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { codexHostWorkspace: api },
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
    expect(model.runtime).toBe('remote')
    expect(model.notices.map((n) => n.id)).toContain('gate')
    const toolbar = () => {
      const bar = model.composer.actionBar
      if (bar.kind !== 'simple') throw new Error('wrong toolbar')
      return bar
    }
    expect(toolbar().selector?.options).toEqual([
      { value: 'codex', label: 'Codex', disabled: false },
      { value: '', label: '正在读取其他 AI…', disabled: true },
    ])
    await act(async () => model.composer.onChange('hello'))
    expect(model.composer.canSubmit).toBe(true)
    await act(async () => failProbe!())
    expect(toolbar().selector?.options).toContainEqual({
      value: '',
      label: '读取失败',
      disabled: true,
    })
    expect(model.composer.canSubmit).toBe(true)
    await act(async () => toolbar().action?.onInvoke())
    const bar = model.composer.actionBar
    if (bar.kind !== 'simple') throw new Error('wrong toolbar')
    await act(async () => {
      bar.selector?.onChange('cursor-cli')
      model.composer.onChange('hello')
    })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('可能卡在等待审批'))
    await act(async () => model.composer.onSubmit())
    expect(host.querySelector('[role=dialog]')).toBeTruthy()
    expect(api.createSession).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.chs-dialog-actions button:last-child')!.click(),
    )
    expect(api.setChatEnabled).toHaveBeenCalledWith({ machineId: 'mac', enabled: true })
    expect(api.createSession).toHaveBeenCalledWith({ ref, harness: 'cursor-cli', text: 'hello' })
    expect(model.composer.actionBar).toEqual({ kind: 'simple', hint: 'Cursor CLI' })
    await act(async () => model.composer.onChange('continue'))
    await act(async () => model.composer.onSubmit())
    expect(api.sendMessage).toHaveBeenCalledWith({ sessionId: 's', text: 'continue' })
    expect(model.composer.submitting).toBe(true)
    await act(async () => model.composer.onStop?.())
    expect(api.interrupt).toHaveBeenCalledWith({ sessionId: 's' })
    for (const link of ['offline', 'reconnecting', 'auth-failed'] as const) {
      await act(async () => useCodexHostSessionStore.setState({ links: { mac: link } }))
      expect(model.composer.canSubmit).toBe(false)
      expect(
        model.notices.some((n) => n.id === (link === 'auth-failed' ? 'auth' : 'offline')),
      ).toBe(true)
    }
    await act(async () => model.header.selector?.onChange(''))
    expect(model.header.title).toBe('新会话')
  } finally {
    await act(async () => root.unmount())
    confirm.mockRestore()
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})
