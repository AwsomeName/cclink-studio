// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
const click = async (text: string) => {
  await act(async () => button(text).click())
}

function input(el: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
import { WebResourcesSidebar } from './WebResourcesSidebar'
import { localWorkspaceRef } from '@shared/workspace-ref'
it('侧栏保留标题，设置矩阵切换需确认且提交原版本，失败后可以继续编辑', async () => {
  const updateAccountGroup = vi.fn().mockRejectedValue(Error('版本过期'))
  vi.stubGlobal('cclinkStudio', {
    webResources: {
      getSnapshot: async () => ({
        success: true,
        data: {
          websites: [],
          principals: [],
          accounts: [],
          accountGroups: [{ id: 'a', revision: 9, name: '旧', accountIds: ['1'] }],
        },
      }),
      updateAccountGroup,
    },
  })
  const ref = localWorkspaceRef('/project')
  await act(async () => root.render(<WebResourcesSidebar surface="sidebar" workspaceRef={ref} />))
  expect(host.textContent).toContain('本机全局')
  await act(async () => root.render(<WebResourcesSidebar workspaceRef={ref} />))
  expect(host.textContent).not.toContain('本机全局')
  await click('新建矩阵')
  const name = host.querySelector<HTMLInputElement>('label input')!
  expect(name.labels?.[0].textContent).toContain('矩阵名称')
  input(name, '草稿')
  await click('编辑')
  expect(name.value).toBe('草稿')
  await click('归档')
  expect(button('放弃草稿')).toBeUndefined()
  expect(button('确认归档')).toBeTruthy()
  await click('编辑')
  await click('放弃草稿')
  expect(name.value).toBe('旧')
  await click('保存')
  expect(updateAccountGroup).toHaveBeenCalledWith(
    expect.objectContaining({ groupId: 'a', expectedRevision: 9 }),
  )
  expect(host.textContent).toContain('版本过期')
  expect(button('保存').disabled).toBe(false)
})

import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { notifyWebResourcesChanged } from './web-resource-events'
const snapshot = {
  success: true,
  data: {
    websites: [],
    principals: [],
    accounts: [],
    accountGroups: [{ id: 'a', revision: 2, name: '本地矩阵', accountIds: ['a'] }],
  },
}
it.each(['/company', '/personal'])('从 %s 进入设置可导入来源配置，设置自身除外', async (path) => {
  const importProjectOpsConfig = vi
    .fn()
    .mockResolvedValue({ success: true, data: { importedCount: 1, skippedCount: 0 } })
  vi.stubGlobal('cclinkStudio', {
    webResources: { getSnapshot: async () => snapshot, importProjectOpsConfig },
  })
  useFixedSpacesStore.setState({
    spaces: {
      personal: { workspacePath: '/personal' },
      company: { workspacePath: '/company' },
      settings: { workspacePath: '/settings' },
    } as unknown as import('@shared/ipc/workspace-state').FixedSpaces,
  })
  useAppPageStore.setState({ settingsReturnTarget: localWorkspaceRef(path) })
  await act(async () =>
    root.render(<WebResourcesSidebar workspaceRef={localWorkspaceRef('/settings')} />),
  )
  await click('导入')
  input(host.querySelector('form input')!, '小组')
  await click('开始导入')
  expect(importProjectOpsConfig).toHaveBeenCalledWith(
    expect.objectContaining({ workspacePath: path }),
  )
  expect(host.textContent).toContain('已导入 1')
  act(() => useAppPageStore.setState({ settingsReturnTarget: localWorkspaceRef('/settings') }))
  expect(button('导入')).toBeUndefined()
})
it.each(['settings', 'sidebar'] as const)(
  '%s 刷新失败保留矩阵，冲突原因替换旧错误且可以重试',
  async (surface) => {
    const getSnapshot = vi
      .fn()
      .mockResolvedValueOnce(snapshot)
      .mockRejectedValueOnce(Error('旧读取故障'))
      .mockResolvedValue(snapshot)
    vi.stubGlobal('cclinkStudio', {
      webResources: {
        getSnapshot,
        updateAccountGroup: async () => ({ success: false, error: { message: '新版本冲突' } }),
      },
    })
    await act(async () =>
      root.render(
        <WebResourcesSidebar surface={surface} workspaceRef={localWorkspaceRef('/project')} />,
      ),
    )
    await act(async () => notifyWebResourcesChanged())
    expect(host.textContent).toContain('旧读取故障')
    await click('编辑')
    await click('保存')
    expect(host.textContent).toContain('新版本冲突')
    expect(host.textContent).not.toContain('旧读取故障')
    await click('重试')
    expect(host.textContent).toContain('本地矩阵')
  },
)

it.each(['改名', '新增重复', '保留项消失'])('确认前%s阻止旧账号合并', async (change) => {
  const data = {
    ...snapshot.data,
    schemaVersion: 3,
    revision: 1,
    websites: [{ id: 's', name: '网站', entryUrl: 'https://example.org' }],
    principals: [{ id: 'p', name: '主体', kind: 'company' }],
    accounts: ['1', '2'].map((id) => ({
      id,
      websiteId: 's',
      principalId: 'p',
      label: '重复',
      browserProfileId: id,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    })),
  }
  const mergeAccounts = vi.fn()
  const getSnapshot = vi.fn(async () => ({ success: true, data: structuredClone(data) }))
  vi.stubGlobal('cclinkStudio', { webResources: { getSnapshot, mergeAccounts } })
  await act(async () =>
    root.render(<WebResourcesSidebar workspaceRef={localWorkspaceRef('/settings')} />),
  )
  await click('保留第 1 项')
  if (change === '改名') data.accounts[1].label = '独立'
  else if (change === '新增重复')
    data.accounts.push({ ...data.accounts[0], id: '3', browserProfileId: '3' })
  else data.accounts.shift()
  data.revision++
  if (change === '改名') await act(async () => notifyWebResourcesChanged())
  else await click('确认合并')
  expect(button('确认合并')).toBeUndefined()
  expect(mergeAccounts).not.toHaveBeenCalled()
  expect(host.textContent).toContain('重新选择')
})
it('归档待确认时改名撤销确认，目标消失后快照故障仍可重试', async () => {
  const getSnapshot = vi.fn().mockResolvedValue(snapshot)
  vi.stubGlobal('cclinkStudio', { webResources: { getSnapshot } })
  await act(async () =>
    root.render(<WebResourcesSidebar workspaceRef={localWorkspaceRef('/settings')} />),
  )
  await click('编辑')
  await click('归档')
  input(host.querySelector('label input')!, '新草稿')
  expect(button('确认归档')).toBeUndefined()
  await click('归档')
  expect(host.textContent).toContain('未保存的修改将丢失')
  getSnapshot.mockResolvedValueOnce({
    success: true,
    data: { ...snapshot.data, accountGroups: [] },
  })
  await act(async () => notifyWebResourcesChanged())
  expect(button('确认归档')).toBeUndefined()
  getSnapshot.mockResolvedValueOnce({
    success: false,
    error: { code: 'STORAGE_UNAVAILABLE', message: '快照读取中断' },
  })
  await act(async () => notifyWebResourcesChanged())
  expect(host.textContent).toContain('快照读取中断')
  await click('重试')
  expect(button('归档')).toBeTruthy()
})
