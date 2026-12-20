// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { DiaryPlanSidebar, PlanSidebarProvider, PlanSidebarSlot } from './plan-sidebar'

it('only portals into the matching visible workspace and cleans up on hide and switch', () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (target: string | null) =>
    act(() => {
      root.render(
        <PlanSidebarProvider>
          {target && <PlanSidebarSlot workspace={target} />}
          <main>
            <DiaryPlanSidebar workspace="/a">空间甲计划</DiaryPlanSidebar>
            <DiaryPlanSidebar workspace="/b">空间乙计划</DiaryPlanSidebar>
          </main>
        </PlanSidebarProvider>,
      )
    })
  try {
    render('/a')
    const slot = host.querySelector('.activity-plan-slot')!
    expect(slot.textContent).toBe('空间甲计划')
    expect(host.querySelector('main')!.textContent).toBe('')
    render('/b')
    expect(slot.textContent).toBe('空间乙计划')
    render(null)
    expect(slot.textContent).toBe('')
    expect(host.textContent).toBe('')
    render('/a')
    expect(host.textContent).toBe('空间甲计划')
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
