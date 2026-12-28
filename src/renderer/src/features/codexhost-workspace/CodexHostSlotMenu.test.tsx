// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexHostHarnessOption } from '@shared/codexhost-session'
import { useSettingsStore } from '../../stores/settings-store'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import {
  CodexHostSlotMenu,
  type CodexHostSlotMenuProps,
  type HostHandoffProposal,
} from './CodexHostSlotMenu'

const off = (name: string, reason: string): CodexHostHarnessOption => ({
  id: name.toLowerCase().replaceAll(' ', '-'),
  name,
  ready: false,
  verified: false,
  reason,
})
const CORE: CodexHostHarnessOption[] = [
  { id: 'codex', name: 'Codex', ready: true, verified: true },
  { id: 'claude-code', name: 'Claude Code', ready: true, verified: true },
  { id: 'antigravity', name: 'agy', ready: false, verified: true, reason: '请登录该 CLI' },
]
const OTHERS = [
  off('Devin', '远端 CodexHost 未找到 CLI'),
  off('Grok', '远端 CodexHost 未找到 CLI'),
  off('Kimi Code', '远端 CodexHost 未找到 CLI'),
  off('Gemini CLI', '远端默认权限跳过审批'),
]
const CURSOR: CodexHostHarnessOption = {
  id: 'cursor-cli',
  name: 'Cursor CLI',
  ready: true,
  verified: false,
}
const proposal = (
  change: Partial<Extract<HostHandoffProposal, { input: unknown }>['input']> = {},
  schedule = false,
) => ({
  schedule,
  input: {
    ref: {
      kind: 'remote' as const,
      transport: 'codexhost' as const,
      endpointId: 'mac',
      workspaceId: '/w',
      path: '/w',
    },
    sessionId: 's',
    epoch: 'e',
    turnId: 't2',
    completedTurnId: 't2',
    target: 'claude-code' as const,
    ...change,
  },
})

let root: Root
let container: HTMLElement
let props: CodexHostSlotMenuProps
beforeEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  props = {
    mode: 'session',
    machineName: 'Mac Studio',
    machineId: 'mac',
    connected: true,
    linkText: '已连接',
    options: [...CORE, ...OTHERS],
    probe: 'done',
    selected: { id: 'codex', name: 'Codex' },
    hostSupportsHandoff: true,
    canSwitch: true,
    running: false,
    fallback: false,
    needsAcknowledgement: (option) => !option.verified,
    propose: vi.fn(() => proposal()),
    onSelect: vi.fn(),
    onHandoff: vi.fn(),
    onCancelReservation: vi.fn(),
    onRefresh: vi.fn(),
    onOpenSettings: vi.fn(),
    close: vi.fn(),
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const show = (change: Partial<CodexHostSlotMenuProps> = {}) => {
  props = { ...props, ...change }
  return act(async () => root.render(<CodexHostSlotMenu {...props} />))
}
const slot = (id: string) =>
  container.querySelector<HTMLButtonElement>('[data-runtime-option="' + id + '"]')
const button = (name: string) =>
  Array.from(container.querySelectorAll('button')).find((b) =>
    (b.getAttribute('aria-label') ?? b.textContent)?.startsWith(name),
  )!
const press = (target: HTMLButtonElement | null) => act(async () => target!.click())
const title = () => container.querySelector('header strong')!.textContent
const banner = () => container.querySelector('.handoff-banner')?.textContent
const escape = () =>
  act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })

it('lists only the three verified AIs, keeping one that is not ready greyed out', async () => {
  await show()
  expect(
    Array.from(container.querySelectorAll('[data-runtime-option]')).map((row) =>
      row.getAttribute('data-runtime-option'),
    ),
  ).toEqual(['codex', 'claude-code', 'antigravity'])
  expect(slot('codex')!.textContent).toBe('Codex默认原生 · 支持图片当前')
  expect(slot('codex')!.getAttribute('aria-current')).toBe('true')
  expect(slot('claude-code')!.disabled).toBe(false)
  expect(slot('antigravity')!.disabled).toBe(true)
  expect(slot('antigravity')!.textContent).toBe('agy请登录该 CLI未就绪')
  expect(container.textContent).not.toContain('Devin')
  expect(button('暂不可用').textContent).toBe('暂不可用4')
  expect(banner()).toBeUndefined()
})

it('groups unavailable AIs by reason and filters by name or reason', async () => {
  await show()
  await press(button('暂不可用'))
  expect(title()).toBe('暂不可用')
  const group = container.querySelector('[aria-label="远端 CodexHost 未找到 CLI"]')!
  expect(group.querySelectorAll('.handoff-chips span')).toHaveLength(3)
  expect(container.textContent!.split('远端 CodexHost 未找到 CLI')).toHaveLength(2)
  expect(container.querySelector('.handoff-detail')!.textContent).toBe(
    'Gemini CLI远端默认权限跳过审批',
  )
  const search = container.querySelector<HTMLInputElement>('input[type=search]')!
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await type('grok')
  // Still a chip under its heading, though only one is left.
  expect(container.querySelector('.handoff-chips')!.textContent).toBe('Grok')
  expect(container.querySelector('.handoff-detail')).toBeNull()
  await type('跳过审批')
  expect(container.querySelector('.handoff-chips')).toBeNull()
  expect(container.querySelector('.handoff-detail')!.textContent).toContain('Gemini CLI')
  await type('nope')
  expect(container.textContent).toContain('没有匹配「nope」')
  await press(button('返回'))
  expect(title()).toBe('远端算力位')
})

it('confirms a handoff on a second page, with a reservation and a fallback variant', async () => {
  await show()
  await press(slot('claude-code'))
  expect(props.propose).toHaveBeenCalledWith('claude-code')
  expect(title()).toBe('交接至 Claude Code')
  expect(container.textContent).toContain('Mac Studio')
  expect(container.textContent).toContain('Codex → Claude Code')
  await press(button('取消'))
  expect(props.onHandoff).not.toHaveBeenCalled()
  await press(slot('claude-code'))
  await press(button('确认切换'))
  expect(props.onHandoff).toHaveBeenCalledWith(proposal())
  expect(props.close).toHaveBeenCalledTimes(1)

  await press(button('返回'))
  await show({ running: true, propose: () => proposal({}, true) })
  expect(slot('claude-code')!.textContent).toContain('本轮后切')
  await press(slot('claude-code'))
  expect(title()).toContain('预约本轮后交接')
  await press(button('确认预约'))
  expect(props.onHandoff).toHaveBeenLastCalledWith(proposal({}, true))

  await press(button('返回'))
  const earlier = proposal({ completedTurnId: 't1' })
  await show({ running: false, fallback: true, propose: () => earlier })
  expect(banner()).toContain('更早的已完成轮次')
  await press(slot('claude-code'))
  expect(button('确认切换').disabled).toBe(true)
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  await press(button('确认切换'))
  expect(props.onHandoff).toHaveBeenLastCalledWith(earlier)
})

it('shows a reservation once and lets the user cancel it', async () => {
  await show({
    running: true,
    blockReason: '请先处理当前交接',
    handoff: { target: 'claude-code', phase: 'reserved' },
  })
  expect(slot('claude-code')!.textContent).toContain('已预约')
  expect(slot('claude-code')!.disabled).toBe(true)
  expect(banner()).toContain('已预约')
  await press(button('取消已预约交接'))
  expect(props.onCancelReservation).toHaveBeenCalled()
  await show({ handoff: { target: 'claude-code', phase: 'unknown' } })
  expect(banner()).toContain('回执未知')
  expect(button('取消已预约交接')).toBeUndefined()
})

it('asks before a new session uses an unverified AI, unless already acknowledged', async () => {
  await show({ mode: 'new', canSwitch: false, options: [...CORE, CURSOR, ...OTHERS] })
  expect(container.textContent).toContain('其他已就绪')
  await press(slot('cursor-cli'))
  expect(container.textContent).toContain('可能卡在等待审批')
  expect(props.onSelect).not.toHaveBeenCalled()
  await press(button('继续使用'))
  expect(props.onSelect).toHaveBeenLastCalledWith(CURSOR, true)
  await press(button('返回'))
  await press(slot('claude-code'))
  expect(props.onSelect).toHaveBeenLastCalledWith(CORE[1], false)
  await show({ needsAcknowledgement: () => false })
  await press(slot('cursor-cli'))
  expect(props.onSelect).toHaveBeenLastCalledWith(CURSOR, false)

  // The page says why it cannot go on, and never calls an unread state "未就绪".
  await show({ needsAcknowledgement: (option) => !option.verified })
  await press(slot('cursor-cli'))
  await show({ probe: 'loading', options: [CORE[0]!] })
  expect(button('继续使用').disabled).toBe(true)
  expect(container.textContent).toContain('正在核对远端 AI 状态')
  expect(container.textContent).not.toContain('未就绪')
  await show({ probe: 'done', connected: false, linkText: '离线' })
  expect(container.textContent).toContain('Mac Studio 离线')
  await show({ connected: true, options: CORE })
  expect(button('继续使用').disabled).toBe(true)
  expect(container.textContent).toContain('当前未就绪')
  await show({ options: [...CORE, CURSOR] })
  expect(button('继续使用').disabled).toBe(false)
})

it('lets a kept unverified choice be confirmed again, and closes on a settled one', async () => {
  await show({
    mode: 'new',
    canSwitch: false,
    options: [...CORE, CURSOR],
    selected: { id: 'cursor-cli', name: 'Cursor CLI' },
  })
  expect(slot('cursor-cli')!.textContent).toContain('当前 · 需确认')
  expect(banner()).toContain('请重新确认使用 Cursor CLI')
  await press(slot('cursor-cli'))
  expect(props.close).not.toHaveBeenCalled()
  await press(button('继续使用'))
  expect(props.onSelect).toHaveBeenCalledWith(CURSOR, true)
  await press(button('返回'))
  await show({ needsAcknowledgement: () => false, close: vi.fn(), onSelect: vi.fn() })
  expect(banner()).toBeUndefined()
  await press(slot('cursor-cli'))
  expect(props.close).toHaveBeenCalledTimes(1)
  expect(props.onSelect).not.toHaveBeenCalled()
})

it('blocks an outdated handoff page, says why, and rechecks only on request', async () => {
  await show({ running: true, propose: () => proposal({}, true) })
  await press(slot('claude-code'))
  expect(button('确认预约').disabled).toBe(false)

  // The turn ended: what was read (a reservation) is not silently turned into a handoff.
  await show({ running: false, propose: () => proposal() })
  expect(button('确认预约')).toBeUndefined()
  expect(banner()).toContain('本轮已结束')
  await press(button('重新核对'))
  expect(props.onHandoff).not.toHaveBeenCalled()
  expect(title()).toBe('交接至 Claude Code')
  expect(button('确认切换').disabled).toBe(false)

  await show({ blockReason: '请先处理原段的审批或提问', propose: () => undefined })
  expect(button('确认切换').disabled).toBe(true)
  expect(banner()).toBe('请先处理原段的审批或提问')
  await show({ blockReason: undefined, probe: 'loading' })
  expect(banner()).toContain('正在核对')
  await show({
    probe: 'done',
    options: [CORE[0]!, { ...CORE[1]!, ready: false, reason: '未登录' }],
  })
  expect(banner()).toContain('当前未就绪：未登录')
  await show({ connected: false, linkText: '离线' })
  expect(banner()).toContain('Mac Studio 离线')

  // A newer failed turn needs its own yes, even if an earlier one was given.
  const failed = proposal({ turnId: 't3', completedTurnId: 't2' })
  await show({ connected: true, options: CORE, propose: () => failed })
  await press(button('重新核对'))
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  expect(button('确认切换').disabled).toBe(false)
  await show({ propose: () => proposal({ turnId: 't4', completedTurnId: 't2' }) })
  await press(button('重新核对'))
  expect(button('确认切换').disabled).toBe(true)
  expect(props.onHandoff).not.toHaveBeenCalled()
})

it('keeps the known list while refreshing and never takes focus from the filter', async () => {
  await show()
  await press(button('暂不可用'))
  const search = container.querySelector<HTMLInputElement>('input[type=search]')!
  search.focus()
  await show({ probe: 'loading' })
  await show({ probe: 'done', options: [...CORE, ...OTHERS.slice(1)] })
  expect(document.activeElement).toBe(search)
  await press(button('返回'))
  await show({ probe: 'loading' })
  expect(slot('claude-code')!.disabled).toBe(true)
  expect(slot('claude-code')!.textContent).toContain('已验证')
  expect(container.textContent).not.toContain('不支持交接')
})

it('keeps a session made by another AI visible and folds unverified AIs away', async () => {
  await show({
    selected: { id: 'cursor-cli', name: 'Cursor CLI' },
    canSwitch: false,
    options: [...CORE, CURSOR, { ...CURSOR, id: 'opencode', name: 'OpenCode' }],
  })
  expect(slot('cursor-cli')!.textContent).toContain('当前')
  expect(slot('claude-code')!.disabled).toBe(true)
  expect(banner()).toContain('不支持交接')
  expect(slot('opencode')).toBeNull()
  await press(button('暂不可用'))
  expect(container.textContent).toContain('OpenCode未经 Studio 验证，仅可用于新会话')
})

it('states a blocking reason once, and refreshes from the header', async () => {
  await show({ blockReason: '请先处理原段的审批或提问' })
  expect(container.textContent!.split('请先处理原段的审批或提问')).toHaveLength(2)
  expect(slot('claude-code')!.disabled).toBe(true)
  await press(button('刷新'))
  expect(props.onRefresh).toHaveBeenCalledTimes(1)

  await show({ blockReason: undefined, probe: 'loading', options: [CORE[0]!] })
  expect(button('刷新').disabled).toBe(true)
  expect(button('刷新').querySelector('.animate-spin')).not.toBeNull()
  expect(slot('claude-code')!.textContent).toContain('检查中')
  expect(slot('claude-code')!.textContent).not.toContain('未就绪')

  await show({ probe: 'failed', probeError: '读取失败' })
  expect(banner()).toBe('读取失败')
  expect(button('刷新').disabled).toBe(false)

  await show({ connected: false, linkText: '离线', probe: 'idle', probeError: '' })
  expect(banner()).toContain('Mac Studio 离线')
  expect(button('刷新').disabled).toBe(true)
  expect(slot('claude-code')!.disabled).toBe(true)
  await press(button('主机与说明'))
  expect(container.textContent).toContain('连接状态离线')
  await press(button('前往主机连接设置'))
  expect(props.close).toHaveBeenCalled()
  expect(props.onOpenSettings).toHaveBeenCalled()
})

it('returns to the first page on Escape before the surface closes', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
  const anchorRef = { current: container }
  const surfaceRoot = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () =>
    surfaceRoot.render(
      <FloatingSurface anchorRef={anchorRef} open onRequestClose={props.close}>
        <CodexHostSlotMenu {...props} />
      </FloatingSurface>,
    ),
  )
  const surface = document.querySelector('.floating-surface')!
  const heading = () => surface.querySelector('header strong')!.textContent
  for (const [selector, name] of [
    ['footer button:last-child', '主机与交接说明'],
    ['footer button:first-child', '暂不可用'],
    ['[data-runtime-option="claude-code"]', '交接至 Claude Code'],
  ] as const) {
    await act(async () => surface.querySelector<HTMLButtonElement>(selector)!.click())
    expect(heading()).toBe(name)
    // The filter field must not keep Escape for itself.
    surface.querySelector<HTMLInputElement>('input')?.focus()
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(heading()).toBe('远端算力位')
    expect(props.close).not.toHaveBeenCalled()
  }
  await escape()
  expect(props.close).toHaveBeenCalledTimes(1)
  await act(async () => surfaceRoot.unmount())
})

it('switches runtime in place when no turn has completed yet', async () => {
  const onStartNewSession = vi.fn()
  await show({
    canSwitch: false,
    canStartNew: true,
    blockReason: '尚无已完成轮次，请继续原会话或新建会话',
    options: [...CORE, CURSOR, ...OTHERS],
    onStartNewSession,
  })
  expect(banner()).toContain('切换 AI 将保留当前页面')
  expect(container.textContent).toContain('原位切换其他 AI')
  expect(slot('claude-code')!.disabled).toBe(false)
  expect(slot('claude-code')!.textContent).toContain('切换')
  expect(slot('cursor-cli')!.disabled).toBe(false)

  await press(slot('claude-code'))
  expect(onStartNewSession).toHaveBeenCalledWith(CORE[1], false)
  expect(props.onHandoff).not.toHaveBeenCalled()
  expect(props.close).toHaveBeenCalledTimes(1)

  await show({
    selected: { id: 'claude-code', name: 'Claude Code' },
    originalHarness: 'codex',
    canSwitch: false,
    canStartNew: true,
    options: [...CORE, CURSOR, ...OTHERS],
    onStartNewSession,
  })
  expect(slot('codex')!.textContent).toContain('恢复原 AI')

  await press(slot('cursor-cli'))
  expect(title()).toBe('使用未验证算力位')
  await show({
    connected: false,
    linkText: '离线',
    canStartNew: false,
    blockReason: '请先核对连接和会话状态',
  })
  expect(button('继续使用').disabled).toBe(true)
  expect(container.textContent).toContain('Mac Studio 离线')

  await show({
    connected: true,
    linkText: '已连接',
    canStartNew: false,
    blockReason: '本轮状态未确认，暂不能切换',
  })
  expect(button('继续使用').disabled).toBe(true)
  expect(container.textContent).toContain('本轮状态未确认')

  await show({ canStartNew: true, blockReason: '尚无已完成轮次，请继续原会话或新建会话' })
  expect(button('继续使用').disabled).toBe(false)
  await press(button('继续使用'))
  expect(onStartNewSession).toHaveBeenLastCalledWith(CURSOR, true)

  await press(button('返回'))
  await show({ selected: CURSOR, originalHarness: 'codex' })
  expect(banner()).toContain('请重新确认使用 Cursor CLI')
  await press(slot('cursor-cli'))
  await press(button('继续使用'))
  expect(onStartNewSession).toHaveBeenLastCalledWith(CURSOR, true)
  await press(button('返回'))
  await show({ canStartNew: true, hasPreviousSegment: true })
  expect(container.textContent).not.toContain('原位切换其他 AI')
  expect(slot('codex')!.disabled).toBe(true)
})

it('offers returning to predecessor or re-handoffing on an empty handed-off segment', async () => {
  const returnProposal: HostHandoffProposal = {
    kind: 'return',
    sessionId: 'b',
    sourceId: 'a',
    target: 'codex',
  }
  const reHandoffProposal: HostHandoffProposal = {
    kind: 'handoff',
    schedule: false,
    reusedSource: { harness: 'codex' },
    input: {
      ref: {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: 'mac',
        workspaceId: '/p',
        path: '/p',
      },
      sessionId: 'a',
      turnId: 't1',
      epoch: 'e1',
      completedTurnId: 't1',
      target: 'antigravity',
    },
  }
  const allReady = CORE.map((item) => ({ ...item, ready: true, reason: undefined }))
  await show({
    options: allReady,
    selected: { id: 'claude-code', name: 'Claude Code' },
    canSwitch: true,
    canStartNew: false,
    hasPreviousSegment: true,
    returnTarget: 'codex',
    propose: (target) => (target === 'codex' ? returnProposal : reHandoffProposal),
  })
  expect(banner()).toContain('直接切回原段 Codex')
  expect(slot('codex')!.textContent).toContain('返回原段')

  await press(slot('codex'))
  expect(title()).toBe('返回原段 Codex')
  expect(container.textContent).toContain('不会创建新会话')
  await press(button('确认切换'))
  expect(props.onHandoff).toHaveBeenCalledWith(returnProposal)

  await press(button('返回'))
  await press(slot('antigravity'))
  expect(title()).toBe('交接至 agy')
  expect(container.textContent).toContain('沿用前段 Codex 已完成的对话交接至 agy')
  await press(button('确认切换'))
  expect(props.onHandoff).toHaveBeenCalledWith(reHandoffProposal)
})

it('keeps all three controls and the blue default while checking or offline', async () => {
  for (const connected of [true, false]) {
    await show({ connected, probe: connected ? 'loading' : 'idle', options: [CORE[0]!] })
    expect(container.querySelectorAll('.drag-handle:enabled')).toHaveLength(3)
    expect(container.querySelectorAll('.move-up')).toHaveLength(3)
    expect(button('上移 Codex').disabled).toBe(true)
    expect(button('上移 Claude Code').disabled).toBe(false)
    expect(button('上移 agy').disabled).toBe(false)
    expect(slot('claude-code')!.disabled).toBe(true)
    expect(slot('codex')!.querySelector('.default-tag:not(.warn)')?.textContent).toBe('默认')
  }
})

it('persists a move past an unavailable first slot during a run without selecting or reserving', async () => {
  const set = vi.fn(async (patch: object) => ({
    success: true,
    settings: { ...useSettingsStore.getState().settings, ...patch },
  }))
  vi.stubGlobal('cclinkStudio', { settings: { set } })
  await show({ running: true, options: [...CORE, CURSOR] })
  expect(container.querySelectorAll('.move-up')).toHaveLength(3)
  await press(button('上移 agy'))
  await press(button('上移 agy'))
  expect(slot('antigravity')!.disabled).toBe(true)
  expect(slot('antigravity')!.querySelector('.default-tag.warn')?.textContent).toBe('首位·未就绪')
  await press(button('上移 Codex'))
  expect(set).toHaveBeenLastCalledWith({
    runtimeOrders: { hosts: { mac: ['codex', 'antigravity', 'claude-code'] } },
  })
  expect(slot('codex')!.querySelector('.default-tag')?.textContent).toBe('默认')
  await show({ probe: 'failed', options: [CORE[0]!] })
  expect(container.querySelectorAll('.drag-handle')).toHaveLength(3)
  await press(button('上移 Claude Code'))
  await press(button('上移 Claude Code'))
  expect(slot('claude-code')!.querySelector('.default-tag.warn')?.textContent).toBe('首位·状态未知')
  await show({ probe: 'done', options: CORE })
  expect(slot('claude-code')?.querySelector('.default-tag')?.textContent).toBe('默认')
  expect(slot('codex')?.getAttribute('aria-current')).toBe('true')
  expect(props.onSelect).not.toHaveBeenCalled()
  expect(props.onHandoff).not.toHaveBeenCalled()
  await show({ machineId: 'other' })
  expect(slot('codex')?.querySelector('.default-tag')).not.toBeNull()
  await show({ machineId: 'mac' })
  expect(slot('claude-code')?.querySelector('.default-tag')).not.toBeNull()
})

it('records a deliberate click even when the displayed default already matches the new draft', async () => {
  await show({ mode: 'new' })
  await press(slot('codex'))
  expect(props.onSelect).toHaveBeenCalledWith(CORE[0], false)
})
