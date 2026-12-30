// @vitest-environment jsdom
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { useOpenCodeStatusStore } from '../../stores/opencode-status-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useAgentStore } from '../../stores/agent-store'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'
import { HandoffMenu } from './HandoffMenu'

const id = 'agent-default'
const state = useAgentStore.getState
const close = vi.fn()
const handoff = vi.fn()
const listMachines = vi.fn()
const refresh = vi.fn(() => new Promise(() => {}))
const agyBoard = (runtime: Record<string, unknown>) =>
  useRuntimeQuotaStore.setState({
    busy: new Set(),
    board: {
      nodes: [
        {
          nodeId: 'local',
          source: 'local',
          runtimes: [
            {
              runtimeId: 'antigravity',
              version: '1.6.4',
              observedAt: 1,
              accounts: [
                { windows: [{ scope: 'Gemini Models', usedPercent: 55, resetsAt: null }] },
              ],
              ...runtime,
            },
          ],
        },
      ],
    } as never,
  })
let root: Root
let container: HTMLDivElement
function button(label: string) {
  const match = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.includes(label) || b.getAttribute('aria-label') === label,
  )
  if (!match) throw Error('Missing ' + label)
  return match
}
const click = (label: string) => React.act(async () => button(label).click())
const show = (modelName = 'test-model') =>
  React.act(async () =>
    root.render(
      <HandoffMenu id={id} settings={{ ...DEFAULT_SETTINGS, modelName }} close={close}>
        运行环境详情
      </HandoffMenu>,
    ),
  )
beforeEach(() => {
  useOpenCodeStatusStore.setState(useOpenCodeStatusStore.getInitialState(), true)
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  vi.stubGlobal('cclinkStudio', {
    settings: {
      set: async (patch: object) => ({
        success: true,
        settings: { ...useSettingsStore.getState().settings, ...patch },
      }),
    },
    agent: { handoff },
    runtimeComponents: { openCode: async () => ({}) },
    codexHostWorkspace: { listMachines },
    computeSlots: { refresh },
  })
  agyBoard({ status: 'ready' })
  vi.clearAllMocks()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => {
  await React.act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
it('limits API approval to the displayed model and keeps the current runtime when only allowing', async () => {
  await show()
  expect(listMachines).not.toHaveBeenCalled()
  await click('需授权')
  const check = () => React.act(async () => container.querySelector('input')!.click())
  await check()
  await show('other-model')
  expect(button('允许并切换').disabled).toBe(true)
  await check()
  await click('仅允许')
  expect(state().conversations[id].handoff?.api?.modelName).toBe('other-model')
  expect(handoff).not.toHaveBeenCalled()
  await click('管理 API 授权')
  await click('撤销本次允许')
  expect(state().conversations[id].handoff?.api).toBeUndefined()
})
it('offers scheduling instead of switching a running conversation and keeps cancellation available', async () => {
  const runId = state().beginRun(id)
  await show()
  await click('本机 Claude')
  expect(button('停止并交接').disabled).toBe(false)
  await click('本轮结束后换')
  expect(state().conversations[id].handoff?.pending).toEqual({
    runId,
    targets: ['claude-local'],
    stop: false,
  })
  expect(handoff).not.toHaveBeenCalled()
  await React.act(() => root.render(null))
  await show()
  await click('取消预定交接')
  expect(state().conversations[id].handoff?.pending).toBeUndefined()
})
it('does not wrap the local shortcut or include an unapproved API', async () => {
  useSettingsStore.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      runtimeOrders: { local: ['claude-local', 'codex', 'claude-code', 'agy'] },
    },
  })
  agyBoard({ status: 'not-installed', accounts: [] })
  await show()
  expect(button('下一个本机算力位').disabled).toBe(true)
  expect(button('本机 Claude').disabled).toBe(false)
})
it('offers the same handoff and review choices in project management', async () => {
  useAgentStore.setState({
    conversations: { [id]: { ...state().conversations[id], hubSource: 'demo/hub' } },
  })
  await show()
  expect(button('本机 Claude').disabled).toBe(false)
  for (const label of ['借用远端', '自动接手', 'OpenCode', 'agy'])
    expect(container.textContent).toContain(label)
  expect(container.textContent).not.toContain('CodexHost')
  expect(listMachines).not.toHaveBeenCalled()
})
it('offers a paired host only for one-off text review, never as a slot', async () => {
  listMachines.mockResolvedValue({
    success: true,
    value: [
      { id: 'one', name: 'A' },
      { id: 'two', name: 'B' },
    ],
  })
  await show()
  expect(container.textContent).not.toContain('CodexHost')
  await click('借用远端')
  expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('发送材料')
  expect(state().conversations[id].handoff).toBeUndefined()
})
it('switches to agy in one click, shows its quota and lets it join the order', async () => {
  handoff.mockResolvedValue({ target: 'agy', skipped: [] })
  await show()
  expect(button('本机 agy').textContent).toContain('Gemini 剩 45%')
  expect(refresh).not.toHaveBeenCalled()
  await click('上移 本机 agy')
  expect(useSettingsStore.getState().settings.runtimeOrders.local).toEqual([
    'codex',
    'agy',
    'claude-local',
    'claude-code',
    'opencode',
  ])
  expect(button('下一个本机算力位').textContent).toContain('本机 agy')
  await click('本机 agy')
  expect(handoff).toHaveBeenCalledWith(
    id,
    expect.objectContaining({ from: 'codex', targets: ['agy'] }),
  )
  expect(state().conversations[id].runtimeBinding).toEqual({ kind: 'acp', implementationId: 'agy' })
  expect(close).toHaveBeenCalled()
})
it('explains why agy is unavailable and checks again on request', async () => {
  agyBoard({ status: 'not-logged-in', accounts: [] })
  await show()
  await click('本机 agy')
  expect(container.textContent).toContain('agy 还没有登录')
  expect(handoff).not.toHaveBeenCalled()
  await click('重新检测')
  expect(refresh).toHaveBeenCalledWith({ scope: 'this-machine' })
  await React.act(async () => agyBoard({ status: 'ready' }))
  await click('切换到 agy')
  expect(handoff).toHaveBeenCalledOnce()
})

it('moves with keyboard focus, without changing the current run, and skips an unapproved paid default', async () => {
  const run = state().beginRun(id)
  await show()
  expect(button('上移 Codex').disabled).toBe(true)
  expect(container.textContent).not.toMatch(/仅当前会话|⇅/)
  await React.act(async () => {
    for (let i = 0; i < 3; i++) button('上移 Claude').click()
  })
  expect(document.activeElement?.closest('[data-slot]')?.getAttribute('data-slot')).toBe(
    'claude-code',
  )
  expect(container.querySelector('.default-tag')?.textContent).toBe('首位·需授权')
  expect(state().conversations[id]).toMatchObject({
    activeRunId: run,
    runtimeBinding: { kind: 'codex' },
  })
  expect(handoff).not.toHaveBeenCalled()
  const next = state().createConversation({ activate: false })
  expect(state().conversations[next].defaultRuntimeNotice).toContain('需授权，已顺延')
  expect(state().conversations[next].runtimeBinding).toEqual({ kind: 'codex' })
})

it('leaves the last confirmed order visible on a settings write failure', async () => {
  vi.stubGlobal('cclinkStudio', {
    ...window.cclinkStudio,
    settings: { set: async () => ({ success: false, error: 'write failed' }) },
  })
  await show()
  await click('上移 本机 Claude')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('保存失败')
  expect(button('上移 Codex').disabled).toBe(true)
  expect(state().conversations[id].runtimeBinding).toEqual({ kind: 'codex' })
})

it('drops where the pointer is released, even before the last move has rendered', async () => {
  await show()
  const rows = [...container.querySelectorAll<HTMLElement>('.sortable-row')]
  rows.forEach((row, i) => {
    row.getBoundingClientRect = () => new DOMRect(0, i * 36, 300, 36)
  })
  const handle = container.querySelector<HTMLElement>('[data-slot="claude-code"] .drag-handle')!
  let captured = false
  handle.setPointerCapture = () => void (captured = true)
  handle.hasPointerCapture = () => captured
  const fire = (type: string, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientY })
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
    handle.dispatchEvent(event)
  }
  await React.act(async () => fire('pointerdown', 126))
  await React.act(async () => {
    fire('pointermove', 2)
    fire('pointerup', 2)
  })
  expect(useSettingsStore.getState().settings.runtimeOrders.local?.[0]).toBe('claude-code')
})

const selection = {
  id: 'agent:connection:demo',
  provider: 'deepseek',
  generation: 'g1',
  model: 'demo',
  effort: 'default',
} as const
const ready = {
  version: '1',
  configured: true,
  model: selection.model,
  selection,
  models: ['demo'],
  effort: selection.effort,
  active: false,
}
function configured() {
  vi.stubGlobal('cclinkStudio', {
    ...window.cclinkStudio,
    runtimeComponents: { openCode: async () => ready },
  })
}
it('shows a single sortable OpenCode row, retains setup and matches the unsorted Windows default', async () => {
  vi.stubGlobal('navigator', { platform: 'Win32' })
  await show()
  expect(container.querySelectorAll('[data-runtime-option="opencode"]')).toHaveLength(1)
  expect(
    container.querySelector('.default-tag')?.closest('[data-slot]')?.getAttribute('data-slot'),
  ).toBe('opencode')
  expect(button('本机 OpenCode').textContent).toContain('默认')
  expect(button('本机 OpenCode').textContent).toContain('去设置')
  expect(button('上移 本机 OpenCode').disabled).toBe(true)
  await click('上移 Codex')
  expect(useSettingsStore.getState().settings.runtimeOrders.local?.slice(0, 2)).toEqual([
    'codex',
    'opencode',
  ])
})

it('moves OpenCode to first and allows a direct manual switch without a grant', async () => {
  configured()
  handoff.mockResolvedValue({ target: 'opencode', skipped: [] })
  await show()
  expect(container.querySelectorAll('.sortable-row')).toHaveLength(5)
  expect(button('拖动调整 本机 OpenCode 顺序')).toBeTruthy()
  for (let i = 0; i < 4; i++) await click('上移 本机 OpenCode')
  expect(button('本机 OpenCode').textContent).toContain('默认')
  const draft = state().createConversation({ activate: false })
  expect(state().conversations[draft].runtimeBinding).toMatchObject({
    implementationId: 'opencode',
  })
  await click('本机 OpenCode')
  expect(handoff.mock.calls[0][1]).toMatchObject({
    targets: ['opencode'],
    next: undefined,
    openCode: undefined,
  })
  expect(button('本机 OpenCode').textContent).toContain('当前')
  expect(button('OpenCode 设置')).toBeTruthy()
})

it('authorizes only the displayed OpenCode connection for the shortcut and revokes it on change', async () => {
  configured()
  useSettingsStore.setState({
    settings: { ...DEFAULT_SETTINGS, runtimeOrders: { local: ['codex', 'opencode'] } },
  })
  await show()
  expect(button('下一个本机算力位').textContent).toContain('本机 Claude')
  await click('自动接手')
  expect(button('OpenCode 接手授权').textContent).toContain('需授权')
  await click('OpenCode 接手授权')
  expect(button('仅允许').disabled).toBe(true)
  await React.act(async () => container.querySelector('input')!.click())
  await click('仅允许')
  expect(button('OpenCode 接手授权').textContent).toContain('已允许')
  expect(handoff).not.toHaveBeenCalled()
  await click('返回算力位')
  expect(button('下一个本机算力位').textContent).toContain('本机 OpenCode')
  await React.act(async () =>
    useOpenCodeStatusStore.setState({
      status: { ...ready, selection: { ...selection, generation: 'g2' } },
    }),
  )
  expect(button('下一个本机算力位').textContent).toContain('本机 Claude')
  await click('自动接手')
  expect(button('OpenCode 接手授权').textContent).toContain('需授权')
})
