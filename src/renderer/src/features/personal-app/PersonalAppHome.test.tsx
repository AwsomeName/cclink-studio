// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { PersonalAppRequest, PersonalAppStatus } from '@shared/ipc/personal-app'
import { defaultSpace, useDiaryNavigation } from '../workspace-open/personal-diary-navigation'
import { PersonalAppHome } from './PersonalAppHome'

vi.mock('../space-views/PersonalDiaryHome', () => ({ PersonalDiaryHome: () => '原空间' }))
vi.mock('../space-views/DiaryTasksView', () => ({}))
vi.mock('../workspace-open/DiarySyncStatus', () => ({}))
vi.mock('../workspace-open/diary-ai', () => ({}))
vi.mock('../workspace-open/workspace-home-navigation', () => ({}))

it('accepts a single confirm click during a poll and ignores the stale preview response', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const preview: PersonalAppStatus = {
    git: true,
    canInit: false,
    exists: true,
    enabled: false,
    mode: 'preview',
    layout: defaultSpace,
    pages: ['今天'],
    build: 'bundled',
    digest: 'a'.repeat(64),
    folders: ['日记', '计划'],
  }
  let finish!: (result: PersonalAppStatus) => void
  const poll = new Promise<PersonalAppStatus>((resolve) => {
    finish = resolve
  })
  const control = vi.fn(async (req: PersonalAppRequest) => {
    if (req.action === 'check') return poll
    if (req.action === 'apply')
      return { ...preview, mode: 'live', enabled: true, usingSource: true }
    return preview
  })
  vi.stubGlobal('cclinkStudio', { personalApp: { control } })
  const original = useDiaryNavigation.getState()
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  try {
    original.setPage('日记')
    await act(async () => root.render(<PersonalAppHome workspacePath="/fixture" settings />))
    await act(async () => el.querySelector('input')!.click())
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(control).toHaveBeenCalledWith(expect.objectContaining({ action: 'check' }))
    await act(async () =>
      el.querySelector<HTMLButtonElement>('.space-confirm button.primary')!.click(),
    )
    expect(control).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'apply', digest: preview.digest, records: true }),
    )
    await act(async () => finish(preview))
    expect(el.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
    expect(el.textContent).toContain('当前使用 我的 Git 代码')
    expect(useDiaryNavigation.getState().page).toBe('日记')
  } finally {
    await act(async () => root.unmount())
    el.remove()
    useDiaryNavigation.setState(original, true)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
