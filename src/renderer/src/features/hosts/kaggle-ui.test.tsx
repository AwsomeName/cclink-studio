// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import {
  KAGGLE_HOST,
  type KaggleRequest,
  type KaggleSnapshot,
  type KaggleJob,
} from '@shared/kaggle-compute'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { HostOverview } from './HostOverview'
import { HostsSidebar } from './HostsSidebar'
import { useHostsStore } from './hosts-store'
import { useKaggleView } from './kaggle-view'
import { KaggleBadge } from './KaggleBadge'
let root: Root, container: HTMLDivElement, state: KaggleSnapshot
const job: KaggleJob = {
  id: 'studio-kg-' + 'a'.repeat(24),
  jobRevision: 1,
  workspaceId: '/work',
  projectKey: 'work',
  script: 'train.py',
  gpu: 'CPU',
  minutes: 60,
  startedAt: 1,
  phase: 'TERMINAL',
  status: 'COMPLETE',
  open: false,
  output: 'results',
  outputs: 1,
  checkpoint: true,
  pull: 'idle',
  cleanup: 'retained',
  kernelDeleted: false,
  datasetDeleted: false,
}
const request = vi.fn(async (input: KaggleRequest) => ({
  ok: true,
  snapshot: state,
  log: input.action === 'logs' ? { text: 'safe log', truncated: true, untrusted: true } : undefined,
}))
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!
const render = () =>
  act(async () =>
    root.render(
      <>
        <HostsSidebar />
        <HostOverview />
        <KaggleBadge />
      </>,
    ),
  )
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  request.mockClear()
  state = {
    health: 'ready',
    revision: 1,
    maskedUser: 'a***',
    accountKey: 'a'.repeat(64),
    jobs: [{ ...job }],
    quota: {
      tpu: null,
      gpu: { usedSec: 0, reservedSec: 1800, totalSec: 3600, remainingSec: 3600 },
      refreshAt: null,
    },
  }
  vi.stubGlobal('cclinkStudio', { kaggleCompute: { request, onChanged: () => () => {} } })
  useKaggleView.setState({ snapshot: undefined, unavailable: undefined })
  useHostsStore.setState({
    ...useHostsStore.getInitialState(),
    snapshot: { hosts: [], sshpass: { available: false }, kaggle: true },
    selectedId: KAGGLE_HOST,
  })
  useOpenProjectsStore.setState({ openWorkspaceRefs: [] })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
it.each(['auth', 'missing'] as const)('detects without project and guides %s', async (health) => {
  state = { health, revision: 1, jobs: [] }
  await render()
  expect(request).toHaveBeenCalledWith({ action: 'refresh' })
  expect(container.textContent).toContain('kaggle auth login')
  expect(container.textContent?.includes('uv tool install kaggle')).toBe(health === 'missing')
  expect(button('＋ 新建任务').disabled).toBe(true)
})
it('shows history and external quota, disables pull and offers project binding', async () => {
  await render()
  expect(container.textContent).toContain('外部会话可能占用配额')
  expect(container.textContent).toContain('TPU')
  expect(container.textContent).toContain('safe log')
  expect(button('需打开原项目才能取回').disabled).toBe(true)
  await act(async () => button('＋ 新建任务').click())
  expect(button('确认隐私清单并提交').disabled).toBe(true)
})
it('follows logs and opens job link without reporting cancellation', async () => {
  state.jobs[0] = { ...job, phase: 'TRACKING', status: 'CANCEL_REQUESTED' }
  await render()
  expect(request).toHaveBeenCalledWith({ action: 'logs', id: job.id, mode: 'follow' })
  await act(async () => button('在 Kaggle 页面取消 ↗').click())
  expect(request).toHaveBeenCalledWith({ action: 'open-url', page: 'job', id: job.id })
  expect(container.textContent).not.toContain('已取消')
  await act(async () =>
    container.querySelector<HTMLInputElement>('.kg input[type=checkbox]')!.click(),
  )
  expect(request).toHaveBeenCalledWith({ action: 'logs', id: job.id, mode: 'stop' })
})
it('preselects resume, defaults offline and requires separate cleanup confirmation', async () => {
  state.jobs[0] = { ...job, pull: 'fetched', open: true }
  useOpenProjectsStore.setState({ openWorkspaceRefs: [localWorkspaceRef('/work')] })
  await render()
  await act(async () => button('续训').click())
  expect(document.querySelector<HTMLInputElement>('#kg-task input[type=checkbox]')?.checked).toBe(
    false,
  )
  expect(
    [...document.querySelectorAll<HTMLSelectElement>('#kg-task select')].some(
      (el) => el.value === job.id,
    ),
  ).toBe(true)
  await act(async () => button('取消').click())
  await act(async () => button('清理').click())
  expect(request.mock.calls.some(([q]) => q.action === 'cleanup')).toBe(false)
  await act(async () => button('确认删除').click())
  expect(request).toHaveBeenCalledWith({
    action: 'cleanup',
    accountKey: state.accountKey,
    id: job.id,
    jobRevision: 1,
  })
})
it('dismisses a draft when the account changes behind an identical mask', async () => {
  state = { ...state, accountKey: 'a'.repeat(64) }
  useOpenProjectsStore.setState({ openWorkspaceRefs: [localWorkspaceRef('/work')] })
  await render()
  await act(async () => button('＋ 新建任务').click())
  expect(button('确认隐私清单并提交').disabled).toBe(false)
  await act(async () =>
    useKaggleView.setState({ snapshot: { ...state, accountKey: 'b'.repeat(64) } }),
  )
  expect(document.querySelector('#kg-task')).toBeNull()
})
