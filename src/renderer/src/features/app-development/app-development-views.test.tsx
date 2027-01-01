// @vitest-environment jsdom
import * as React from 'react'
import { act, useState } from 'react'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import * as localFiles from '../local-browse/open-local-path'
import { useAgentStore } from '../../stores/agent-store'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProductNode, ProductSnapshot } from '@shared/app-development'
import {
  AppDevelopmentDetail,
  AppDevelopmentTree,
  type AppDevelopmentViewProps,
  type ProductTreeLayout,
} from './AppDevelopmentViews'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.scrollTo = vi.fn()
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

function node(
  kind: ProductNode['kind'],
  key: string,
  parentKey: string | null,
  extra: Partial<ProductNode> = {},
): ProductNode {
  return {
    kind,
    key,
    id: key,
    name: key,
    path: 'product/' + key,
    parentKey,
    featureId: '子功能',
    roundId: 'R1',
    description: '',
    issues: [],
    references: [],
    bindable: true,
    ...extra,
  }
}
const group = node('group', '基础', null)
const feature = node('feature', '子功能', '功能', {
  featureWorkflow: {
    total: 2,
    confirmed: 1,
    completed: 0,
    pendingAsks: 0,
    designDone: false,
    developmentDone: false,
    casesCount: 0,
    gapsCount: 0,
    casesConfirmed: false,
    finalSigned: false,
    badgeText: '1/2',
    badgeTone: 'muted',
  },
})
const screen = node('screen', '首页', '子功能', {
  screenWorkflow: {
    confirmed: false,
    design: '未定',
    development: '未开始',
    badge: '未定',
    hasAlternativeB: false,
  },
})
const child = node('screen', '抽屉', '首页', {
  parentScreenId: '首页',
  screenSpec: { states: [{ name: '加载中' }, { name: '加载完成' }], happen: [], look: [] },
  screenWorkflow: {
    confirmed: true,
    design: '已定',
    development: '开发中',
    badge: '开发中',
    hasAlternativeB: false,
  },
})
const scene = node('scene', '同步', '子功能', {
  sceneSpec: { trigger: '联网', response: '拉取', result: '已同步' },
  issues: ['标识冲突'],
})
const snapshot: ProductSnapshot = {
  productId: 'p',
  format: 'book',
  complete: true,
  status: 'ready',
  issues: [],
  nodes: [
    group,
    node('group', '偏好', '基础'),
    node('feature', '功能', '偏好', { featureId: '功能' }),
    feature,
    screen,
    child,
    scene,
    node('feature', '其他', null, { featureId: '其他', references: ['子功能/抽屉'] }),
  ],
}
function props(selected: ProductNode | null): AppDevelopmentViewProps {
  return {
    snapshot,
    selected,
    notice: '',
    via: null,
    onSelect: vi.fn(),
    onRefresh: vi.fn(),
    onOverview: vi.fn(),
    onReveal: vi.fn(),
    revealVersion: 0,
  }
}
async function click(selector: string) {
  const el = host.querySelector<HTMLElement>(selector)
  expect(el, selector).toBeTruthy()
  await act(async () => el!.click())
}
it('多级树保留祖先和引用，展开独立于选择，折叠汇总不重复统计引用', async () => {
  const view = props(child)
  function Tree() {
    const [layout, setLayout] = useState<ProductTreeLayout>({ closed: false, collapsed: [] })
    return <AppDevelopmentTree {...view} layout={layout} onLayout={setLayout} />
  }
  await act(async () => root.render(<Tree />))
  expect(host.querySelector('.is-active[role=treeitem]')?.getAttribute('aria-level')).toBe('6')
  expect(host.querySelectorAll('.appdev-row.is-active .appdev-guides .is-active')).toHaveLength(5)
  expect(host.querySelector('[role=tree]')?.textContent).not.toMatch(/加载中|自有画面|引用画面/)
  await click('[aria-label="收起子功能"]')
  expect(view.onSelect).not.toHaveBeenCalled()
  expect(host.querySelector('.appdev-rollup')?.textContent).toBe('冲突 1 · 待处理 1 · 运行中 1')
  await click('[aria-label="展开子功能"]')
  await click('[title^="只读引用"]')
  expect(view.onSelect).toHaveBeenCalledWith(child, snapshot.nodes.at(-1))
  expect(host.querySelector('[title^="只读引用"]')?.textContent).toBe('抽屉')
  const scroller = host.querySelector('.appdev-tree-scroll')!
  const scroll = async (top: number) =>
    act(async () => {
      scroller.scrollTop = top
      scroller.dispatchEvent(new Event('scroll'))
    })
  expect(host.querySelector('.appdev-ancestors')).toBeNull()
  await scroll(29)
  await click('.appdev-ancestors button')
  await scroll(0)
  expect(host.querySelector('.appdev-ancestors')).toBeNull()
  expect(view.onSelect).toHaveBeenCalledWith(group)
  await click('.appdev-overview')
  expect(view.onOverview).toHaveBeenCalledOnce()
  const select = host.querySelector('select')!
  await act(async () => {
    select.value = 'running'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(host.querySelector('[role=tree]')?.textContent).not.toContain('同步')
  expect(host.querySelector('[aria-level="6"]')?.textContent).toContain('抽屉')
})

it('两行抬头可以展开、折叠、从筛选中定位当前项，不切换选择', async () => {
  const view = props(child)
  function Tree() {
    const [layout, setLayout] = useState<ProductTreeLayout>({ closed: false, collapsed: [] })
    return (
      <AppDevelopmentTree
        {...view}
        onTreeAction={vi.fn()}
        projectName="项目名"
        layout={layout}
        onLayout={setLayout}
      />
    )
  }
  await act(async () => root.render(<Tree />))
  expect(host.querySelector('.appdev-tree-title')?.textContent).toBe('功能目录 (3)')
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('.appdev-tree-head button')].map((b) => b.title),
  ).toEqual(['项目总览', '定位当前选中项', '新建节点', '全部折叠', '重新扫描', '收起功能目录'])
  expect(host.querySelector('.appdev-tree > .appdev-overview')).toBeNull()
  await click('[title="全部折叠"]')
  expect(host.querySelectorAll('[role=treeitem]')).toHaveLength(2)
  await click('[title="全部展开"]')
  expect(host.querySelector('.is-active .appdev-row-name')?.textContent).toBe('抽屉')
  await click('[aria-label="收起子功能"]')
  expect(host.querySelector('.appdev-row.is-active')).toBeNull()
  const filter = host.querySelector('select')!
  await act(async () => {
    filter.value = 'issues'
    filter.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('[title="定位当前选中项"]')
  expect(filter.value).toBe('all')
  expect(host.querySelector('.is-active .appdev-row-name')?.textContent).toBe('抽屉')
  expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: 'center' })
  expect(view.onSelect).not.toHaveBeenCalled()
})

it('功能和首个总览子行共用选择，待确认与编号、非首轮显示独立', async () => {
  const item = {
    ...feature,
    number: '8.3',
    roundId: 'R2',
    featureWorkflow: { ...feature.featureWorkflow!, pendingAsks: 1 },
  }
  const view = props(item)
  view.snapshot = {
    ...snapshot,
    nodes: [
      { ...group, number: '8' },
      { ...item, parentKey: group.key },
      { ...screen, screenIndex: 7 },
    ],
  }
  function Tree() {
    const [layout, setLayout] = useState<ProductTreeLayout>({ closed: false, collapsed: [] })
    return <AppDevelopmentTree {...view} layout={layout} onLayout={setLayout} />
  }
  await act(async () => root.render(<Tree />))
  expect([...host.querySelectorAll('.appdev-row-number')].map((n) => n.textContent)).toEqual([
    '8',
    '8.3',
    '7.',
  ])
  expect([...host.querySelectorAll('.appdev-tree-round')].map((n) => n.textContent)).toEqual(['R2'])
  const row = host.querySelector('[title^="功能 ·"]')!
  expect(row.nextElementSibling?.querySelector('.appdev-row-name')?.textContent).toBe('总览')
  expect(row.nextElementSibling?.querySelector('.is-warn')?.textContent).toBe('待确认')
  expect(host.querySelectorAll('[aria-selected="true"]')).toHaveLength(1)
  await click('[title^="功能 ·"] .appdev-row-name')
  await click('.is-overview.is-active')
  expect(view.onSelect).toHaveBeenCalledTimes(2)
  expect(view.onSelect).toHaveBeenCalledWith(view.snapshot.nodes[1], undefined, undefined, true)
  await click('[aria-label="收起子功能"]')
  expect(host.querySelector('.is-overview')).toBeNull()
  expect(row.getAttribute('aria-selected')).toBe('true')
  expect(view.onSelect).toHaveBeenCalledTimes(2)
  const input = host.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '7.')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(host.querySelector('[title^="画面 ·"] .appdev-row-number')?.textContent).toBe('7.')
})

it('未决、进行中、复核均优先于旧的已开发徽章，完成只显示带说明的绿勾', async () => {
  const done = { ...child.screenWorkflow!, development: '已完成', badge: '✓ 已开发' }
  const pages = [
    { pendingAsk: true },
    { design: '需重定' as const },
    { confirmed: false },
    { hasAlternativeB: true },
    { development: '排队中' },
    { development: '开发中' },
    { development: '待审查' },
    {},
    { development: '已完成（原有实现）' },
    { finalSigned: true },
  ].map((change, i) =>
    node('screen', '页' + i, feature.key, { screenWorkflow: { ...done, ...change } }),
  )
  const render = async (developmentDone: boolean) =>
    act(async () =>
      root.render(
        <AppDevelopmentTree
          {...props(null)}
          snapshot={{
            ...snapshot,
            nodes: [
              {
                ...feature,
                parentKey: null,
                featureWorkflow: { ...feature.featureWorkflow!, completed: 2, developmentDone },
              },
              ...pages,
              { ...scene, screenWorkflow: done },
            ],
          }}
        />,
      ),
    )
  await render(false)
  expect([...host.querySelectorAll('.appdev-row .is-warn')].map((n) => n.textContent)).toEqual([
    '待确认',
    '需重定',
    '待定',
    '挑 A/B',
    '冲突',
  ])
  expect([...host.querySelectorAll('.is-run')].map((n) => n.textContent)).toEqual([
    '排队中',
    '开发中',
  ])
  expect(host.querySelectorAll('.is-wait')).toHaveLength(3)
  const filter = host.querySelector('select')!
  const setFilter = (value: string) =>
    act(async () => {
      filter.value = value
      filter.dispatchEvent(new Event('change', { bubbles: true }))
    })
  await setFilter('wait')
  expect(host.querySelectorAll('[title^="画面 ·"]')).toHaveLength(3)
  await render(true)
  await setFilter('done')
  expect(host.querySelectorAll('[title^="画面 ·"]')).toHaveLength(3)
  expect(host.querySelector('.appdev-row-issue')).toBeNull()
  const checks = [...host.querySelectorAll<HTMLElement>('.appdev-done-check')]
  expect(checks.map((n) => n.title)).toEqual(['已开发', '原有实现', '已签收'])
  expect(checks.every((n) => n.textContent === '✓')).toBe(true)
})

it('抽屉只列所属功能的真实文件，复用文件树打开、右键与键盘菜单', async () => {
  const oldFs = useFsStore.getState()
  const oldRef = useWorkspaceStore.getState().activeWorkspaceRef
  const open = vi.spyOn(localFiles, 'openLocalFile').mockResolvedValue(undefined)
  const base = '/demo/product/子功能'
  const folders: Record<string, string[]> = {
    '/demo': ['product/'],
    '/demo/product': ['子功能/'],
    [base]: ['node.yaml', 'screens/', 'mockups/', '子目录/', 'runs/'],
    [base + '/runs']: ['1-define/'],
    [base + '/runs/1-define']: ['review.json', 'tmp.json'],
    [base + '/screens']: ['真实.yaml', '链接.yaml'],
    [base + '/mockups']: ['真实.html'],
  }
  vi.stubGlobal('cclinkStudio', {
    fs: {
      readDir: async (path: string) =>
        folders[path].map((item) => {
          const name = item.replace(/\/$/, '')
          return {
            name,
            path: path + '/' + name,
            type: item.endsWith('/') ? 'directory' : 'file',
            extension: name.slice(name.lastIndexOf('.')),
            ...(name === '链接.yaml' ? { symbolicLink: { target: '/other' } } : {}),
          }
        }),
    },
  })
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/demo' } })
    useFsStore.setState({ workspacePath: '/demo', tree: [] })
    await act(async () => root.render(<AppDevelopmentTree {...props(child)} />))
    expect(host.querySelector('.appdev-node-files')?.textContent).toContain('本节点文件 (4)')
    expect(host.querySelector('.appdev-file-list')).toBeNull()
    await click('.appdev-node-files > button')
    const files = [...host.querySelectorAll<HTMLButtonElement>('.appdev-file-list button')]
    expect(files.map((f) => f.title)).toEqual([
      base + '/node.yaml',
      base + '/screens/真实.yaml',
      base + '/mockups/真实.html',
      base + '/runs/1-define/review.json',
    ])
    files[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    expect(useContextMenuStore.getState().target).toMatchObject({
      kind: 'file',
      workspaceKey: '/demo',
      path: files[1].title,
      extension: '.yaml',
    })
    files[2].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
    )
    expect(useContextMenuStore.getState().target).toMatchObject({
      kind: 'file',
      path: files[2].title,
    })
    expect(open).not.toHaveBeenCalled()
    await click('.appdev-file-list button')
    expect(open).toHaveBeenCalledWith(files[0].title, { workspaceOnly: false })
    await act(async () => root.render(<AppDevelopmentTree {...props(null)} />))
    expect(host.querySelector('.appdev-file-list button')).toBeNull()
  } finally {
    open.mockRestore()
    useContextMenuStore.getState().hide()
    await act(async () => {
      useWorkspaceStore.setState({ activeWorkspaceRef: oldRef })
      useFsStore.setState(oldFs)
    })
  }
})

it('选择子页后状态只在样稿内切换，四站共享所属子功能，切站不重新选中', async () => {
  const view = props(child)
  view.onReadCases = vi.fn(async () => null)
  view.onReadIterate = vi.fn(async () => null)
  view.onSelectState = vi.fn()
  await act(async () => root.render(<AppDevelopmentDetail {...view} />))
  await click('.appdev-state-tabs button:last-child')
  expect(view.onSelectState).toHaveBeenCalledWith(child, '加载完成', undefined)
  await click('.appdev-mockup-toolbar [aria-expanded=true]')
  expect(host.querySelector('.appdev-split-right')).toBeNull()
  await click('.appdev-stations button:nth-child(2)')
  expect(host.querySelector('.appdev-station-panel')?.textContent).toContain('抽屉')
  await click('.appdev-stations button:nth-child(3)')
  expect(view.onReadCases).toHaveBeenCalledWith(feature.path)
  await click('.appdev-stations button:nth-child(4)')
  expect(view.onReadIterate).toHaveBeenCalledWith(feature.path)
  expect(view.onSelect).not.toHaveBeenCalled()
  await click('.appdev-stations button:first-child')
  await click('.appdev-page-links button')
  expect(view.onSelect).toHaveBeenCalledWith(screen)
  for (const selected of [group, null, scene]) {
    await act(async () => root.render(<AppDevelopmentDetail {...view} selected={selected} />))
    expect(host.querySelectorAll('.appdev-stations button')).toHaveLength(4)
  }
  expect(host.querySelectorAll('.appdev-scene section')).toHaveLength(3)
  expect(host.querySelector('.appdev-scene')?.textContent).toContain('已同步')
  expect(host.querySelector('.appdev-mockup-card')).toBeNull()
})

async function submitTreeForm() {
  await act(async () => {
    host
      .querySelector('dialog form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}
it('总览和侧栏共用空态入口，扫描仅在确认后提交勾选项', async () => {
  const action = vi.fn(async () => ({
    message: '只读',
    suggestions: [
      { source: 'pages/a.tsx', name: 'A' },
      { source: 'pages/b.tsx', name: 'B' },
    ],
  }))
  const view = { ...props(null), snapshot: { ...snapshot, nodes: [] }, onTreeAction: action }
  await act(async () =>
    root.render(
      <>
        <AppDevelopmentTree {...view} />
        <AppDevelopmentDetail {...view} />
      </>,
    ),
  )
  expect(host.querySelector('[aria-label="新建节点"]')).toBeTruthy()
  expect(host.textContent?.match(/新建首个功能/g)).toHaveLength(2)
  await click('.appdev-tree-empty .appdev-tree-actions button:last-child')
  expect(action).toHaveBeenCalledWith({ action: 'previewSource' })
  expect(host.querySelector<HTMLButtonElement>('dialog [type=submit]')?.disabled).toBe(true)
  await click('dialog input[type=checkbox]')
  expect(action).toHaveBeenCalledOnce()
  await submitTreeForm()
  expect(action).toHaveBeenLastCalledWith({ action: 'importSource', sources: ['pages/a.tsx'] })
})
it('挂载子界面使用当前画面稳定标识，引用只读', async () => {
  const action = vi.fn(async () => ({ message: '完成' }))
  const view = { ...props(child), onTreeAction: action }
  await act(async () => root.render(<AppDevelopmentDetail {...view} />))
  expect(host.textContent).toContain('挂载子界面')
  await click('.appdev-tree-actions button')
  const input = host.querySelector('dialog input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '确认')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await submitTreeForm()
  expect(action).toHaveBeenCalledWith({
    action: 'create',
    kind: 'screen',
    name: '确认',
    parent: { path: child.path, id: child.id },
  })
  await act(async () => root.render(<AppDevelopmentDetail {...view} via={feature} />))
  expect(host.querySelector('.appdev-tree-actions')).toBeNull()
})
it('冲突详情显示副本路径及预览映射，确认时沿用预览', async () => {
  const copy = node('feature', '副本', null, {
    id: '子功能',
    bindable: false,
    issues: ['标识 子功能 重复：原件、副本'],
  })
  const mapping = [{ path: copy.path, id: copy.id!, newId: crypto.randomUUID() }]
  const action = vi.fn(async () => ({ message: '重置', mapping }))
  const view = {
    ...props(copy),
    snapshot: { ...snapshot, nodes: [feature, copy] },
    onTreeAction: action,
  }
  await act(async () => root.render(<AppDevelopmentDetail {...view} />))
  expect(host.textContent).toContain(copy.path)
  await click('.appdev-tree-actions button')
  expect(host.textContent).toContain(mapping[0].newId)
  expect(action).toHaveBeenCalledOnce()
  await submitTreeForm()
  expect(action).toHaveBeenLastCalledWith({
    action: 'resolveCopy',
    path: copy.path,
    id: copy.id,
    mapping,
  })
})

it('右键和 Shift+F10 命中其他节点及引用，不触发点击选择', async () => {
  const view = props(child)
  await act(async () => root.render(<AppDevelopmentTree {...view} />))
  const row = host.querySelector('[role=treeitem]')!
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  expect(useContextMenuStore.getState().target).toMatchObject({
    kind: 'app-development',
    nodeKey: group.key,
  })
  host
    .querySelector('[title^="只读引用"]')!
    .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }))
  expect(useContextMenuStore.getState().target).toMatchObject({
    nodeKey: child.key,
    reference: 'source',
  })
  expect(view.onSelect).not.toHaveBeenCalled()
  expect(host.querySelector('[aria-selected=true]')?.textContent).toContain('抽屉')
  useContextMenuStore.getState().hide()
})

it('keeps the same iframe on a fresh snapshot with an unchanged grant', async () => {
  const render = async (origin: string) => {
    const page = { ...child, mockupPath: 'product/f/mockups/test.html' }
    const view = {
      ...props(page),
      mockupOrigin: origin,
      snapshot: { ...snapshot, nodes: snapshot.nodes.map((n) => (n === child ? page : n)) },
    }
    await act(async () => root.render(<AppDevelopmentDetail {...view} />))
    return host.querySelector('iframe')
  }
  const original = await render('https://mockup.test')
  expect(original).toBeTruthy()
  expect(await render('https://mockup.test')).toBe(original)
  expect(await render('https://new.test')).not.toBe(original)
})

it('normal and fullscreen frames only open menus for their own origin and bounded context data', async () => {
  document.body.appendChild(host)
  const origin = 'https://mockup.test'
  const page = { ...child, mockupPath: 'product/f/mockups/test.html' }
  const view = {
    ...props(page),
    mockupOrigin: origin,
    snapshot: { ...snapshot, nodes: snapshot.nodes.map((n) => (n === child ? page : n)) },
  }
  const chat = useAgentStore.getState()
  const input = chat.conversations[chat.activeConversationId]?.input
  const message = {
    __studioMockup: true,
    type: 'contextmenu',
    text: '开关',
    tag: 'button',
    x: 100,
    y: 200,
  }
  const menu = () => useContextMenuStore.getState()
  try {
    await act(async () => root.render(<AppDevelopmentDetail {...view} />))
    const send = (frame: HTMLIFrameElement, extra: object = {}, from = origin) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: from,
          source: frame.contentWindow,
          data: { ...message, ...extra },
        }),
      )
    const normal = host.querySelector('iframe')!
    for (const fullscreen of [false, true]) {
      if (fullscreen) await click('.appdev-zoom-tools button:last-child')
      const frame = host.querySelectorAll('iframe')[fullscreen ? 1 : 0]
      const scale = fullscreen ? 1 : 0.5
      Object.defineProperties(frame, { offsetWidth: { value: 400 }, offsetHeight: { value: 600 } })
      frame.getBoundingClientRect = () =>
        ({ left: 20, top: 30, width: 400 * scale, height: 600 * scale }) as DOMRect
      menu().hide()
      send(frame, {}, 'https://other.test')
      if (fullscreen) send(normal)
      for (const data of [
        { action: 'send' },
        { text: 'x'.repeat(61) },
        { tag: 'button onclick=' },
        { x: Infinity },
        { y: NaN },
        { state: '其他' },
        { text: 'a\nb' },
      ])
        send(frame, data)
      expect(menu().open).toBe(false)
      send(frame)
      expect(menu()).toMatchObject({
        open: true,
        x: 20 + 100 * scale,
        y: 30 + 200 * scale,
        target: {
          kind: 'app-development',
          nodeKey: child.key,
          control: '开关',
          item: { type: 'mockup', state: '加载中' },
        },
      })
      send(frame, { x: -100, y: 1e9 })
      expect(menu()).toMatchObject({ x: 20, y: 30 + 600 * scale - 1 })
      expect(useAgentStore.getState().conversations[chat.activeConversationId]?.input).toBe(input)
      expect(useAgentStore.getState().conversations).toBe(chat.conversations)
    }
  } finally {
    menu().hide()
    host.remove()
  }
})

it('独立派发深层子页，按需包含已定稿下级，分组和功能均按归属支持单行与合批', async () => {
  const page = (item: ProductNode): ProductNode => ({
    ...item,
    screenWorkflow: { ...child.screenWorkflow!, digest: 'd-' + item.id, development: '未开始' },
  })
  const drawer = page(child)
  const nested = page(node('screen', '弹窗', '抽屉'))
  const offline = page(scene)
  const view = props(drawer)
  view.snapshot = {
    ...snapshot,
    nodes: [group, { ...feature, parentKey: group.key }, screen, drawer, nested, offline],
  }
  const send = vi.fn(async () => null)
  view.onDevelopAction = send
  const show = async (selected: ProductNode) =>
    act(async () => root.render(<AppDevelopmentDetail {...view} selected={selected} />))
  await show(drawer)
  await click('.appdev-stations button:nth-child(2)')
  expect(host.textContent).toContain('单独派发本页开发')
  expect(host.querySelector('.appdev-station-panel')!.textContent).not.toContain('同步')
  await click('.appdev-dev-box .is-primary')
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ featurePath: feature.path, screens: { 抽屉: 'd-抽屉' } }),
  )
  await click('.appdev-dev-box input')
  await click('.appdev-dev-box .is-primary')
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ screens: { 抽屉: 'd-抽屉', 弹窗: 'd-弹窗' } }),
  )
  await show(offline)
  await click('.appdev-dev-box .is-primary')
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ screens: { 同步: 'd-同步' } }))
  for (const selection of [group, view.snapshot.nodes[1]]) {
    await show(selection)
    expect(host.querySelectorAll('.appdev-dev-check-row')).toHaveLength(3)
    await click('.appdev-dev-check-row:nth-child(2) button')
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ screens: { 弹窗: 'd-弹窗' } }))
    await click('.appdev-dev-box .is-primary')
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ screens: { 抽屉: 'd-抽屉', 弹窗: 'd-弹窗', 同步: 'd-同步' } }),
    )
  }
})

function checklistView(selected: ProductNode, question = false) {
  const view = props(selected)
  const owner = {
    ...feature,
    parentKey: group.key,
    featureWorkflow: {
      ...feature.featureWorkflow!,
      caseRun: { active: true, status: '写作中', jobId: 'j', conversationId: 'c', runId: 'r' },
    },
  }
  view.snapshot = { ...snapshot, nodes: [group, owner, screen, child, scene] }
  const send = vi.fn(async () => null)
  view.onCasesAction = send
  view.onViewRun = vi.fn()
  const common = { round: 1, given: '', when: '', then: '', seen: false, status: '待检查' as const }
  view.onReadCases = async (featurePath) => ({
    featurePath,
    featureId: feature.id!,
    featureName: feature.name,
    situations: [],
    totalCases: 3,
    totalBlocks: 3,
    totalCells: 18,
    coveredCells: 3,
    missingCells: 15,
    naCells: 0,
    developmentDone: false,
    designDone: true,
    stationPassed: !question,
    authoringRuns: 0,
    authoringRound: 0,
    history: [],
    issues: [],
    blocks: [screen, child, scene].map((page) => ({
      screenId: page.id!,
      isUnassigned: false,
      designDigest: 'd',
      syncDigest: 'd',
      cells: [],
      caseIds: [],
      missing: 5,
      naCount: 0,
      reviewStatus: 'unreviewed' as const,
      title: page.name,
      digest: 'd-' + page.id,
      designConfirmed: true,
      changed: page === child,
    })),
    cases: [
      {
        ...common,
        id: 'c1',
        name: '登录成功',
        type: '正常进入',
        screen: screen.id!,
        verify: '机器',
      },
      {
        ...common,
        id: 'c2',
        name: '切后台恢复',
        type: '中途打断',
        screen: child.id!,
        verify: '素材',
      },
      {
        ...common,
        id: 'c3',
        name: '观察动画',
        type: '正常进入',
        screen: scene.id!,
        verify: '人工',
      },
    ],
    questions: question
      ? [
          {
            id: 'q',
            type: '中途打断',
            revision: 'v',
            screen: child.id!,
            text: '是否保留？',
            options: ['保留', '清除'],
          },
        ]
      : [],
  })
  return { view, send, owner }
}
it('CasesStationView 深层页和场景只显示本页，快捷增删、切换、同步和右键发送均绑定原功能', async () => {
  const { view, send } = checklistView(child)
  await act(async () => root.render(<AppDevelopmentDetail {...view} />))
  await click('.appdev-stations button:nth-child(3)')
  const list = () => host.querySelector('.appdev-checklist')!
  expect(list().textContent).toContain('免审直通已就绪')
  expect(list().textContent).not.toMatch(/登录成功|观察动画|全部确认|覆盖表/)
  expect(host.querySelector('.appdev-stations button:nth-child(4)')?.className).not.toContain(
    'is-locked',
  )
  const row = list().querySelector('article')!
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  expect(useContextMenuStore.getState().target).toMatchObject({
    kind: 'app-development',
    nodeKey: feature.key,
    item: { type: 'case', caseId: 'c2' },
  })
  useContextMenuStore.getState().hide()
  await click('.appdev-checklist-row .appdev-button')
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'toggleVerify', caseId: 'c2', screenId: child.id }),
  )
  await click('[aria-label="删除 切后台恢复"]')
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'deleteCase', caseId: 'c2' }),
  )
  await click('.appdev-checklist > .appdev-cases-hero-actions button:last-child')
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'author', mode: 'sync', screenId: child.id }),
  )
  const input = list().querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '中断时不丢输入',
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
  })
  expect(send).toHaveBeenLastCalledWith({
    action: 'quickAdd',
    name: '中断时不丢输入',
    screenId: child.id,
    expectedDigest: 'd-抽屉',
    featurePath: feature.path,
  })
  await act(async () => root.render(<AppDevelopmentDetail {...view} selected={scene} />))
  expect(list().textContent).toContain('本人真机主观走查')
  expect(list().textContent).not.toContain('切后台恢复')
  await click('.appdev-checklist .appdev-cases-hero button')
  expect(host.querySelector('.appdev-stations [aria-pressed=true]')?.textContent).toContain(
    '实机与迭代',
  )
})
it('CasesStationView 分组和功能汇总三组，歧义由用户选择，界面标签定位子页，胶囊支持查看与停止', async () => {
  const { view, send, owner } = checklistView(group, true)
  await act(async () => root.render(<AppDevelopmentDetail {...view} />))
  await click('.appdev-stations button:nth-child(3)')
  for (const selected of [group, owner]) {
    await act(async () => root.render(<AppDevelopmentDetail {...view} selected={selected} />))
    expect(host.querySelectorAll('.appdev-checklist-row')).toHaveLength(3)
    for (const text of ['核心主流程', '关键异常与打断', '本人真机主观走查', '规则歧义 · 需你拍板'])
      expect(host.textContent).toContain(text)
    expect(host.textContent).not.toContain('免审直通已就绪')
  }
  await click('.appdev-cases-question-card button')
  expect(send).toHaveBeenLastCalledWith({
    action: 'answerQuestion',
    questionId: 'q',
    choice: '保留',
    expectedQuestion: 'v',
    featurePath: feature.path,
  })
  await click('.appdev-run-status')
  await click('.appdev-run-row button')
  expect(send).toHaveBeenLastCalledWith({
    action: 'cancelAuthor',
    jobId: 'j',
    featurePath: feature.path,
  })
  await click('.appdev-run-row button:last-child')
  expect(view.onViewRun).toHaveBeenCalledWith('c')
  const link = [...host.querySelectorAll<HTMLButtonElement>('.appdev-checklist-copy button')].find(
    (b) => b.textContent?.includes('抽屉'),
  )!
  await act(async () => link.click())
  expect(view.onSelect).toHaveBeenCalledWith(child)
  expect(host.querySelector('.appdev-stations [aria-pressed=true]')?.textContent).toContain(
    '定产品',
  )
})
