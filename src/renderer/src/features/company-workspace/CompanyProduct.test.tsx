// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendItem, BackendDetection } from '@shared/local-backends'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { LocalRequest, LocalResult } from '@shared/ipc/local-backends'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import { manual } from '../local-backends/AddLocalBackend'
import { ProductCard, ProductEditor } from './CompanyProduct'
import { DashboardHome } from './DashboardPanel'

const ref = localWorkspaceRef('/company')
const previous = useWorkspaceStore.getState()
const spaces = useFixedSpacesStore.getState()
const workspace = vi.fn<(root: string, input: LocalRequest) => Promise<LocalResult>>()
let host: HTMLDivElement
let app: ReturnType<typeof createRoot>
const click = async (text: string) =>
  act(async () =>
    Array.from(host.querySelectorAll('button'))
      .find((b) => b.textContent === text)!
      .click(),
  )
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  workspace.mockReset().mockResolvedValue({ ok: true, value: { items: [], products: [] } })
  vi.stubGlobal('cclinkStudio', {
    localBackends: { workspace },
    companyWorkspace: {
      onChanged: () => () => {},
      listDashboards: async () => ({ success: true, data: [] }),
    },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, generation: 123 })
  useFixedSpacesStore.setState({
    spaces: {
      version: 1,
      company: { workspacePath: ref.path, projectId: 'company' },
      personal: null,
      legacyDefaultPath: '',
    },
  })
  host = document.createElement('div')
  app = createRoot(host)
})
afterEach(async () => {
  await act(async () => app.unmount())
  useWorkspaceStore.setState(previous, true)
  useFixedSpacesStore.setState(spaces, true)
  vi.unstubAllGlobals()
})
it('空态保留用途和添加操作，读取失败不显示空态', async () => {
  const add = vi.fn()
  await act(async () => app.render(<DashboardHome workspaceRef={ref} onAdd={add} />))
  expect(host.querySelector('[data-empty=true]')?.textContent).toContain('关联本地服务或网址看板')
  expect(host.querySelector('.dashboard-grid')).toBeNull()
  await click('＋ 关联产品 / 看板')
  expect(add).toHaveBeenCalledWith(true)
  workspace.mockResolvedValue({ ok: false, code: 'product', error: '读取失败' })
  await act(async () => app.render(<DashboardHome workspaceRef={ref} revision={1} />))
  expect(host.querySelector('[data-empty=true]')).toBeNull()
  expect(host.textContent).toContain('读取失败')
})
it('按目录区分前后端，默认选择根目录 start，切换脚本重置表单，失败回退手工', async () => {
  const draft = (cwd: string, name: string, kind: BackendDetection['kind']): BackendDetection => ({
    draft: {
      ...manual,
      name: cwd,
      start: { ...manual.start, cwd, script: { name, manager: 'npm' } },
    },
    kind,
    keys: [],
    ports: [],
    sources: ['清单'],
  })
  const source = { path: '/fixture', token: 'host-token', node: '/bin/node' }
  workspace.mockResolvedValueOnce({
    ok: true,
    value: {
      items: [],
      source,
      drafts: [
        draft('.', 'dev', 'backend'),
        draft('frontend', 'dev', 'frontend'),
        draft('.', 'start', 'backend'),
      ],
    },
  })
  await act(async () => app.render(<ProductEditor root={ref.path} close={vi.fn()} url={vi.fn()} />))
  await click('选择本地工程')
  expect(workspace).toHaveBeenCalledWith(ref.path, { action: 'chooseSource', company: false })
  expect(host.textContent).toContain('已发现 1 个前端 + 1 个 Node 后端')
  expect(host.textContent).toContain('未确定监听端口')
  expect(host.querySelector<HTMLInputElement>('input[type=number]')?.value).toBe('')
  const select = host.querySelector<HTMLSelectElement>('[aria-label=识别结果]')!
  expect(select.selectedOptions[0].textContent).toContain('start')
  await act(async () => {
    select.value = '1'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(host.querySelector<HTMLInputElement>('.local-fields input')?.value).toBe('frontend')
  workspace.mockResolvedValueOnce({
    ok: true,
    value: {
      items: [],
      source: { ...source, token: 'new' },
      drafts: [],
      notice: '未发现脚本，请手动填写',
    },
  })
  await click('选择本地工程')
  expect(host.textContent).toContain('未发现脚本，请手动填写')
  expect(host.querySelector('textarea')).not.toBeNull()
  expect(workspace.mock.calls.some(([, input]) => input.action === 'start')).toBe(false)
})
it.each([false, true])('停止失败仍尝试另一项，并汇总全部失败（第二项失败 %s）', async (both) => {
  const items = ['后端', '前端'].map(
    (name, index) =>
      ({
        ...manual,
        id: String(index),
        name,
        pid: index + 5,
        state: 'running',
        revision: 1,
        project: { id: 'project', path: '/fixture' },
        events: [],
        crashes: 0,
      }) satisfies BackendItem,
  )
  workspace.mockImplementation(async (_, input) =>
    input.action === 'stop' && (both || input.id === '0')
      ? { ok: false, code: 'STOP_FAILED', error: '无法停止' + input.id }
      : { ok: true, value: { items: [] } },
  )
  await act(async () =>
    app.render(
      <ProductCard
        root={ref.path}
        product={{ id: '0', frontendId: '1', name: '产品', path: '/fixture' }}
        items={items}
      />,
    ),
  )
  await click('停止')
  expect(workspace.mock.calls.map(([, i]) => i).filter((i) => i.action === 'stop')).toEqual([
    { action: 'stop', id: '0' },
    { action: 'stop', id: '1' },
  ])
  const error = host.querySelector('[role=alert]')?.textContent
  expect(error).toContain('后端（无法停止0）')
  expect(error?.includes('前端（无法停止1）')).toBe(both)
})
