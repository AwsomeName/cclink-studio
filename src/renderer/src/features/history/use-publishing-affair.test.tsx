// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { usePublishingAffair } from './use-publishing-affair'

it('drops stale publishing links on a failed refresh and ignores late replies', async ({
  onTestFinished,
}) => {
  const ref = localWorkspaceRef('/a')
  const affair = {
    id: 'old',
    kind: 'article-publishing',
    workspaceRef: ref,
    articlePublishing: { execution: { status: 'draft' } },
  }
  const getAffair = vi.fn().mockResolvedValue({ success: true, data: affair.id })
  const getSnapshot = vi.fn().mockResolvedValue({ success: true, data: { affairs: [affair] } })
  let refresh!: () => void
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    historyFiles: { getAffair },
    webAffairs: {
      getSnapshot,
      onChanged(cb: () => void) {
        refresh = cb
        return vi.fn()
      },
    },
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  function View() {
    const { affair, error } = usePublishingAffair('/a/历史.work.md', ref, true)
    return <div>{affair?.id ?? error}</div>
  }
  onTestFinished(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })
  await act(async () => root.render(<View />))
  expect(host.textContent).toBe('old')
  let release!: () => void
  getAffair.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ success: true, data: affair.id })
      }),
  )
  await act(async () => {
    refresh()
  })
  getAffair.mockResolvedValueOnce({ success: false, error: '关联已失效' })
  await act(async () => {
    refresh()
  })
  expect(host.textContent).toBe('关联已失效')
  await act(async () => {
    release()
  })
  expect(host.textContent).toBe('关联已失效')
  getSnapshot.mockResolvedValueOnce({ success: false, error: { message: '读取失败' } })
  await act(async () => {
    refresh()
  })
  expect(host.textContent).toBe('读取失败')
})
