// @vitest-environment jsdom
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { useAgentStore } from '../../stores/agent-store'
import { HandoffMenu } from './HandoffMenu'

const id = 'agent-default'
const state = useAgentStore.getState
const close = vi.fn()
const handoff = vi.fn()
const listMachines = vi.fn()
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
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    agent: { handoff },
    runtimeComponents: { openCode: async () => ({}) },
    codexHostWorkspace: { listMachines },
  })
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
  state().updateHandoff(id, { handoffOrder: ['claude-local', 'codex', 'codexhost', 'claude-code'] })
  await show()
  expect(button('下一个本机算力位').disabled).toBe(true)
  expect(button('本机 Claude').disabled).toBe(false)
})
it('keeps manual local choices but omits unsupported handoff actions for reading', async () => {
  useAgentStore.setState({
    conversations: { [id]: { ...state().conversations[id], hubSource: 'demo/hub' } },
  })
  await show()
  expect(button('本机 Claude').disabled).toBe(false)
  expect(container.textContent).not.toMatch(/借用远端|CodexHost|自动接手|OpenCode/)
  await click('排序')
  expect(container.textContent).not.toContain('CodexHost')
  expect(listMachines).not.toHaveBeenCalled()
})
it('requires fresh consent when changing a host and leaves text-only review separate', async () => {
  listMachines.mockResolvedValue({
    success: true,
    value: [
      { id: 'one', name: 'A' },
      { id: 'two', name: 'B' },
    ],
  })
  await show()
  await click('CodexHost')
  const select = container.querySelector('select')!
  const pick = (value: string) =>
    React.act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  await pick('one')
  await React.act(async () => container.querySelector('input')!.click())
  expect(button('授权本会话').disabled).toBe(false)
  await pick('two')
  expect(button('授权本会话').disabled).toBe(true)
  await click('返回算力位')
  await click('借用远端')
  expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('发送材料')
  expect(state().conversations[id].handoff?.remote).toBeUndefined()
})
