// @vitest-environment jsdom
import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { ActivityBar } from '../../components/activity-bar/ActivityBar'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { diaryPages, useDiaryNavigation } from './personal-diary-navigation'

describe('personal-diary-navigation & ActivityBar diary order', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      projectAffair: {
        listProjectAffairs: async () => ({ success: true, data: [] }),
        onChanged: () => () => undefined,
      },
      historyFiles: {
        list: async () => ({ success: false as const, error: 'not-configured' }),
        onChanged: () => () => undefined,
      },
      scheduledTasks: {
        inspect: async () => ({ tasks: [] }),
        onChanged: () => () => undefined,
      },
    }

    useTabStore.setState(useTabStore.getInitialState(), true)
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState(), true)
    useDiaryNavigation.setState({ page: '今天', openPlanByWorkspace: {} })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    vi.unstubAllGlobals()
    container?.remove()
    container = null
  })

  it('orders 今天 → 主页 → 日记 and defaults to 今天', () => {
    expect(diaryPages.slice(0, 3)).toEqual(['今天', '主页', '日记'])
    expect(useDiaryNavigation.getState().page).toBe('今天')
  })

  it('isolates currently open long-term plan by workspace in memory', () => {
    useDiaryNavigation.getState().setOpenPlan('/space-a', '/space-a/计划/长期/商业计划.md')
    expect(useDiaryNavigation.getState().openPlanByWorkspace['/space-a'] ?? null).toBe(
      '/space-a/计划/长期/商业计划.md',
    )
    expect(useDiaryNavigation.getState().openPlanByWorkspace['/space-b'] ?? null).toBeNull()

    useDiaryNavigation.getState().setOpenPlan('/space-b', '/space-b/计划/长期/工作计划.md')
    expect(useDiaryNavigation.getState().openPlanByWorkspace['/space-a'] ?? null).toBe(
      '/space-a/计划/长期/商业计划.md',
    )
    expect(useDiaryNavigation.getState().openPlanByWorkspace['/space-b'] ?? null).toBe(
      '/space-b/计划/长期/工作计划.md',
    )

    useDiaryNavigation.getState().setOpenPlan('/space-a', null)
    expect(useDiaryNavigation.getState().openPlanByWorkspace['/space-a'] ?? null).toBeNull()
    expect(useDiaryNavigation.getState().openPlanByWorkspace['/space-b'] ?? null).toBe(
      '/space-b/计划/长期/工作计划.md',
    )
  })

  it('keeps 今天 → 主页 → 日记 together and makes hosting available in the local diary directory', async () => {
    // 1. Fixed My Space
    useFixedSpacesStore.setState({
      spaces: {
        personal: {
          workspacePath: '/my-space',
          projectId: 'p-1',
        },
        company: null,
      } as never,
    })
    useWorkspaceStore.setState({
      activeWorkspaceRef: localWorkspaceRef('/my-space'),
      settingsSnapshot: {
        workspacePath: '/my-space',
        revision: 'rev-1',
        status: 'saved',
        settings: { version: 1, name: '我的空间', type: 'diary' },
      },
    })

    await act(async () => {
      root!.render(createElement(ActivityBar))
    })

    const toggle = container!.querySelector<HTMLButtonElement>('.cap-select-btn')!
    const openList = () =>
      act(async () => container!.querySelector<HTMLButtonElement>('.cap-select-btn')!.click())
    await openList()
    const getFeatureLabels = (): string[] => {
      const buttons = document.querySelectorAll('[role="listbox"] button')
      return Array.from(buttons, (btn) =>
        (btn.querySelector('.activity-bar-label')?.textContent ?? '').trim(),
      )
    }

    expect(getFeatureLabels()).toEqual([
      '默认能力',
      '今天',
      '日记',
      '计划',
      '文件',
      '同步',
      '交办',
      '浏览器',
      '写作',
      '视频创作',
    ])
    const openDirectory = () =>
      act(async () => container!.querySelector<HTMLButtonElement>('.activity-all')!.click())
    for (const label of ['计划', '文件', '默认能力', '今天', '默认能力']) {
      if (toggle.getAttribute('aria-expanded') !== 'true') await openList()
      await act(async () =>
        document
          .querySelector<HTMLButtonElement>(`[role="option"][aria-label="${label}"]`)!
          .click(),
      )
      expect(toggle.textContent).toBe(label)
      expect(document.querySelector('[role="listbox"]')).toBeNull()
    }
    expect(useDiaryNavigation.getState().page).toBe('今天')
    expect(container!.querySelector('.activity-calendar')).toBeTruthy()
    await openDirectory()
    const sync = [...document.querySelectorAll<HTMLButtonElement>('.cap-popup .cap-locked')].find(
      (item) => item.textContent?.startsWith('同步'),
    )
    expect(sync).toBeDefined()
    await act(async () => sync!.click())
    expect(useDiaryNavigation.getState().page).toBe('Git')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('同步')
    expect(document.querySelector('.cap-popup')).toBeNull()
    await act(async () => toggle.click())
    await openDirectory()
    for (const label of ['主页', '事务', '财务', '科技日报', '个性化'])
      expect(document.querySelector(`.cap-popup [aria-label="${label}"]`)).toBeTruthy()
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('.cap-pin[aria-label="固定到常用：个性化"]')!
        .click(),
    )
    await openList()
    await act(async () => {
      useDiaryNavigation.getState().setPage('日记')
      const entry = document.querySelector<HTMLButtonElement>('button[aria-label="个性化"]')!
      entry.click()
      entry.click()
    })
    expect(useDiaryNavigation.getState().page).toBe('日记')
    expect(
      useTabStore.getState().tabs.filter((t) => t.settingsSection === 'personalization'),
    ).toHaveLength(1)
    // 2. Another independent diary workspace (not fixed My Space)
    await act(async () => {
      useWorkspaceStore.setState({
        activeWorkspaceRef: localWorkspaceRef('/other-diary-project'),
        settingsSnapshot: {
          workspacePath: '/other-diary-project',
          revision: 'rev-1',
          status: 'saved',
          settings: { version: 1, name: '研究日记', type: 'diary' },
        },
      })
    })

    await openList()
    expect(getFeatureLabels().slice(0, 6)).toEqual([
      '默认能力',
      '今天',
      '主页',
      '日记',
      '计划',
      '文件',
    ])
    expect(getFeatureLabels()).not.toContain('个性化')
    await openDirectory()
    for (const label of ['前端', '后端'])
      expect(document.querySelector(`.cap-popup [aria-label="${label}"]`)).toBeTruthy()
  })
})
