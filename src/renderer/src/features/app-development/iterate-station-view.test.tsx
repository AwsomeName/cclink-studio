// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, it, vi, expect } from 'vitest'
import type { ProductNode, ProductIterateSnapshot } from '@shared/app-development'
import { useAndroidStore } from '../../stores/android-store'
import { IterateStationView } from './IterateStationView'
vi.mock('../../components/workbench/AndroidDisplay', () => ({ AndroidDisplay: () => <canvas /> }))
vi.mock('./MockupViewer', () => ({ MockupViewer: () => <div>定稿画面</div> }))
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
const action = vi.fn(async () => ({ ok: true }) as never)
const key = vi.fn(async () => ({ success: true }))
const feature = { key: 'f', path: 'product/f' } as ProductNode
const screens = [
  { id: 'a', name: '抽屉', key: 'a', screenWorkflow: { confirmed: true } },
] as ProductNode[]
const data = {
  featurePath: feature.path,
  appVersion: 'v5',
  testedBuild: 'b'.repeat(64),
  developmentDone: true,
  checklistReady: true,
  issues: [],
  jobs: [],
  reasons: [],
  blocks: [
    {
      screenId: 'a',
      title: '抽屉',
      developmentDone: true,
      casesConfirmed: true,
      comparison: { items: [], conclusion: '未对照' },
    },
  ],
  cases: [
    { id: 'walk', screen: 'a', name: '真人检查', isWalkthrough: true, walkBinding: 'user' },
    { id: 'auto', screen: 'a', name: '登录', latestResult: { state: 'PASSED' } },
  ],
  issuesList: ['a', 'a', 'b'].map((screenId, i) => ({
    filePath: 'p' + i,
    id: 'ISSUE-000' + i,
    screenId,
    open: true,
    summary: '问题' + i,
    state: 'CONFIRMED',
  })),
} as unknown as ProductIterateSnapshot
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  vi.stubGlobal('cclinkStudio', { android: { pressKey: key } })
  useAndroidStore.getState().reset()
  action.mockClear()
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
const render = async (focusId?: string) =>
  act(async () => {
    root.render(
      <IterateStationView
        feature={feature}
        focusId={focusId}
        screens={screens}
        reloadToken={0}
        onReadIterate={async () => data}
        onIterateAction={action}
        onOpenStation={vi.fn()}
        onOpenScreen={vi.fn()}
      />,
    )
  })
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(name))!
const click = async (name: string) => act(async () => button(name).click())
it('在线单页：投屏与定稿并排、按键、抓图、合批派修、装包、本人走查', async () => {
  useAndroidStore.setState({ activeSerial: 'usb', deviceMode: 'physical' })
  await render('a')
  expect(host.querySelector('canvas')).toBeTruthy()
  expect(host.textContent).not.toContain('问题2')
  await click('真机 ↔')
  expect(host.textContent).toContain('定稿画面')
  await click('桌面')
  expect(key).toHaveBeenCalledWith('home')
  await click('截屏记问题')
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'createIssue', screenId: 'a', device: 'usb', capture: true }),
  )
  await click('合批')
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'repair', issueIds: ['ISSUE-0000', 'ISSUE-0001'] }),
  )
  await click('装新包复测')
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'install', screenId: 'a' }))
  await click('实机测试项')
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'walkSign', caseId: 'walk', binding: 'user' }),
  )
})
it('离线功能汇总：保留样稿、可附图与快记，不允许点装机', async () => {
  await render()
  expect(host.textContent).toContain('离线截图模式')
  expect(host.textContent).toContain('问题2')
  expect(host.textContent).toContain('定稿画面')
  expect(button('装新包复测').disabled).toBe(true)
  expect(host.querySelector('canvas')).toBeNull()
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', {
    value: [new File(['img'], 'p.png', { type: 'image/png' })],
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  expect(host.querySelector('img')?.src).toContain('data:image/png;base64,')
  await act(async () => {
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'createIssue', capture: false, pngBase64: 'aW1n' }),
  )
  await click('合批')
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'repair',
      issueIds: ['ISSUE-0000', 'ISSUE-0001', 'ISSUE-0002'],
    }),
  )
})

it('问题单定位单页，预览可取消，确认沿用预览版本跳回定产品，历史只读', async () => {
  const page = { screenId: 'a', title: '抽屉', productRound: 'R2', accepted: true }
  const preview = vi.fn(async () => ({
    featurePath: feature.path,
    screenId: 'a',
    issueId: 'ISSUE-0000',
    from: 'R2',
    to: 'R3',
    revision: 'preview-2',
    affected: [page],
    unaffected: [{ ...page, screenId: 'b', title: '付款页', productRound: 'R1' }],
    cases: [{ id: 'TC-01', name: '确认金额', screen: 'a' }],
    comparisons: [{ screenId: 'a', title: '抽屉', items: ['按钮位置'] }],
  }))
  const onOpenScreen = vi.fn()
  const snapshot = {
    ...data,
    productRound: 'R2',
    blocks: [{ ...data.blocks[0], ...page }],
    signoffs: [
      {
        signoffId: 'id',
        scope: { kind: 'screen', screenId: 'a' },
        screens: [page],
        productRound: 'R1',
        signedAt: '2026-12-29T04:00:00Z',
        appVersion: 'v1.0',
        note: '首轮通过',
      },
    ],
  } as unknown as ProductIterateSnapshot
  await act(async () => {
    root.render(
      <IterateStationView
        feature={feature}
        screens={screens}
        reloadToken={0}
        onReadIterate={async () => snapshot}
        onPreviewRound={preview}
        onIterateAction={action}
        onOpenStation={vi.fn()}
        onOpenScreen={onOpenScreen}
      />,
    )
  })
  await click('历史签收记录')
  expect(host.textContent).toMatch(/R1.*单页.*抽屉.*v1.0.*首轮通过/)
  expect(host.querySelector('[role=tabpanel] button')).toBeNull()
  await click('问题与迭代')
  await click('开启下一轮迭代（R3）')
  expect(preview).toHaveBeenCalledWith({
    featurePath: feature.path,
    screenId: undefined,
    issueId: undefined,
  })
  await click('取消（不改动文件）')
  expect(action).not.toHaveBeenCalled()
  expect(host.querySelector('dialog')).toBeNull()
  await click('转 R3 改产品设计')
  expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ issueId: 'ISSUE-0000' }))
  const dialog = host.querySelector('dialog')!
  expect(dialog.textContent).toMatch(/R2 → R3.*抽屉.*确认金额.*按钮位置.*保持不变.*付款页/)
  expect(dialog.querySelector('textarea')!.value).toBe('问题0')
  await act(async () =>
    dialog
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
  expect(action).toHaveBeenCalledWith({
    action: 'startRound',
    featurePath: feature.path,
    screenId: 'a',
    issueId: 'ISSUE-0000',
    note: '问题0',
    expectedRevision: 'preview-2',
  })
  expect(onOpenScreen).toHaveBeenCalledWith(screens[0])
})
