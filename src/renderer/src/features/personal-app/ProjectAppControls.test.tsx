// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CustomStatus } from '@shared/ipc/personal-app'
import { openHosting } from './hosting-navigation'
import { ProjectAppControls } from './ProjectAppControls'

const state = vi.hoisted(() => ({
  generation: 1,
  activeWorkspaceRef: { kind: 'local', path: '/demo' },
  settingsSnapshot: { workspacePath: '/demo', customSpace: false },
}))
vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: Object.assign((select: (s: unknown) => unknown) => select(state), {
    getState: () => state,
  }),
}))
vi.mock('../../stores/fs-store', () => ({
  useFsStore: { getState: () => ({ refreshWorkspace: vi.fn() }) },
}))
vi.mock('../workspace-open/fixed-spaces-store', () => ({
  useFixedSpacesStore: (select: (s: unknown) => unknown) => select({ spaces: {} }),
}))
vi.mock('./hosting-navigation', () => ({ openHosting: vi.fn(), legacyApp: 'app' }))
let node: HTMLDivElement
let root: ReturnType<typeof createRoot>
const request = vi.fn(
  async (): Promise<CustomStatus> => ({ git: true, exists: false, enabled: false }),
)
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { personalApp: { workspace: request } })
  node = document.createElement('div')
  root = createRoot(node)
  request.mockReset()
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
it.each([
  [{ enabled: true, exists: true }, '管理应用', '已启用'],
  [{ enabled: true }, '管理应用', '已启用'],
  [{ exists: true, git: true }, '预览应用', '已存在模板'],
  [{ error: '无法读取' }, '无法读取', null],
] as const)('keeps %o visible with accurate badge', async (result, label, badge) => {
  request.mockResolvedValueOnce(result)
  await act(async () => root.render(<ProjectAppControls />))
  expect(node.querySelector('details')).toBeNull()
  expect(node.textContent).toContain(label)
  const badgeText = node.querySelector('.workspace-settings-badge')?.textContent ?? null
  expect(badgeText).toBe(badge)
  if (label === '管理应用') {
    await act(async () =>
      Array.from(node.querySelectorAll('button'))
        .find((b) => b.textContent === label)!
        .click(),
    )
    expect(openHosting).toHaveBeenCalledWith('/demo', 'apps', { autoOpen: false })
  }
})
it('reveals seed errors and switches from the empty disclosure to the existing template after success', async () => {
  await act(async () => root.render(<ProjectAppControls />))
  const details = node.querySelector('details')!
  expect(details.open).toBe(false)
  await act(async () => details.querySelector('summary')!.click())
  const click = (label: string) =>
    act(async () =>
      Array.from(node.querySelectorAll('button'))
        .find((b) => b.textContent === label)!
        .click(),
    )
  request.mockRejectedValueOnce(Error('写入失败'))
  await click('添加空白模板并预览')
  expect(node.querySelector('details')).toBeNull()
  expect(node.querySelector('[role=alert]')?.textContent).toContain('写入失败')
  request.mockResolvedValueOnce({ exists: true, git: true })
  await click('添加空白模板并预览')
  expect(node.querySelector('details')).toBeNull()
  expect(node.textContent).toContain('预览应用')
})
