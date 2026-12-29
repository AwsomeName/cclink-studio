// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  useDataSourceStore.setState(useDataSourceStore.getInitialState())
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

import type { DataSourceConfig } from '@shared/ipc/data-source'
import { DataSourcesPanel } from './DataSourcesPanel'
import { useDataSourceStore } from '../../stores/data-source-store'
it('侧栏保持查询入口，设置显示悬空、免密与凭证类型，测试拒绝后可重试', async () => {
  const sources = ['a', 'b', 'c'].map((id) => ({ id, name: id, authRef: id }))
  vi.stubGlobal('cclinkStudio', {
    dataSource: {
      listSources: async () => ({ success: true, data: sources }),
      testConnection: vi
        .fn()
        .mockRejectedValueOnce(Error('连接中断'))
        .mockResolvedValue({ success: true, data: { ok: true, sourceId: 'a' } }),
    },
    credentials: {
      listMetadata: async () => ({
        success: true,
        metadata: [
          { id: 'a', configured: true, kind: 'basic' },
          { id: 'b', configured: true, kind: 'generic', fieldNames: ['authType'] },
        ],
      }),
    },
  })
  await act(async () => root.render(<DataSourcesPanel />))
  expect(host.textContent).toContain('Saved Queries')
  expect(button('测试连接')).toBeUndefined()
  await act(async () => root.render(<DataSourcesPanel configuration />))
  for (const label of ['用户名与密码', '免密', '删除旧条目会清掉'])
    expect(host.textContent).toContain(label)
  await click('测试连接')
  expect(host.textContent).toContain('连接中断')
  expect(button('测试连接').disabled).toBe(false)
  await click('测试连接')
  expect(host.textContent).toContain('连接正常')
  expect(host.textContent).not.toContain('连接中断')
})
it('旧请求和查询拒绝均不能释放新列表的锁或回写旧数据', async () => {
  let first!: () => void, second!: () => void
  const listSources = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = () => resolve({ success: true, data: [{ id: 'old' }] })
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          second = () => resolve({ success: true, data: [{ id: 'new' }] })
        }),
    )
  vi.stubGlobal('cclinkStudio', {
    dataSource: {
      listSources,
      listSavedQueries: vi.fn().mockRejectedValue(Error('失败')),
      saveQuery: vi.fn().mockRejectedValue(Error('失败')),
    },
  })
  const state = useDataSourceStore.getState
  const older = state().loadSources(),
    latest = state().loadSources()
  first()
  await older
  await state().loadSavedQueries()
  await expect(
    state().saveQuery({ sourceId: 'a', collection: 'x', query: {}, name: 'x' }),
  ).rejects.toThrow('失败')
  expect(state().loading).toBe(true)
  expect(state().sources[0]?.id).not.toBe('old')
  second()
  await latest
  expect(state().loading).toBe(false)
  expect(state().sources[0].id).toBe('new')
})

import { DataSourceQueryTab } from './DataSourceQueryTab'
import type { Tab } from '../../types'
it.each(['传输异常', '结构化错误'])('侧栏关闭时查询标签也显示保存失败 %s', async (kind) => {
  vi.stubGlobal('cclinkStudio', {
    dataSource: {
      listSources: async () => ({ success: true, data: [] }),
      listSavedQueries: async () => ({ success: true, data: [] }),
      saveQuery:
        kind === '传输异常'
          ? vi.fn().mockRejectedValue(Error('查询写入失败'))
          : vi.fn().mockResolvedValue(failed('查询写入失败')),
    },
  })
  const tab = { dataSourceQuery: { sourceId: 'x', collection: 'items' } } as Tab
  await act(async () => root.render(<DataSourceQueryTab tab={tab} />))
  await click('保存')
  expect(host.textContent).toContain('查询写入失败')
  expect(host.textContent).not.toContain('查询已保存')
})
it('离线索引不阻止本地已存查询，晚到的全量列表不能回滚', async () => {
  let finish!: () => void
  vi.stubGlobal('cclinkStudio', {
    dataSource: {
      listSources: async () => ({ success: true, data: [{ id: 'offline', name: '离线源' }] }),
      listCollections: async () => ({ success: false, error: { message: '索引离线' } }),
      listSavedQueries: (id?: string) =>
        id
          ? Promise.resolve({ success: true, data: [{ sourceId: id, id: 'a', name: '本地查询' }] })
          : new Promise((resolve) => {
              finish = () => resolve({ success: true, data: [] })
            }),
    },
  })
  await act(async () => root.render(<DataSourcesPanel />))
  const state = useDataSourceStore.getState()
  const older = state.loadSavedQueries()
  await act(async () => state.selectSource('offline'))
  await act(async () => {
    finish()
    await older
  })
  expect(host.textContent).toContain('本地查询')
  expect(host.textContent).toContain('索引离线')
})

import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../common/Toast'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { createDataSourceContextCommands } from '../../features/context-actions/domains/data-source-context-actions'
const failed = (message: string) => ({
  success: false,
  error: { code: 'DATA_SOURCE_INTERNAL_ERROR', message },
})
it('列表并发刷新不吞测试结果，右键使用目标源反馈且清掉上次结果', async () => {
  let resume!: () => void
  const testConnection = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = () => resolve(failed('甲离线'))
        }),
    )
    .mockResolvedValue(failed('乙离线'))
  const sources = ['甲', '乙'].map((id) => ({
    id,
    name: id,
    scope: 'workspace',
    type: 'elasticsearch',
    endpoint: 'http://localhost:9200',
    readOnly: true,
    timeoutMs: 5000,
    maxRows: 100,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }))
  vi.stubGlobal('cclinkStudio', {
    credentials: { listMetadata: async () => ({ success: true, metadata: [] }) },
    dataSource: { listSources: async () => ({ success: true, data: sources }), testConnection },
  })
  await act(async () => root.render(<DataSourcesPanel configuration />))
  await click('测试连接')
  await act(async () => useDataSourceStore.getState().loadSources())
  expect(button('测试连接').disabled).toBe(true)
  await act(async () => resume())
  const notice = (i: number) =>
    host.querySelectorAll('.project-panel-row')[i].nextElementSibling!.textContent
  expect(notice(0)).toContain('甲离线')
  await act(async () => useDataSourceStore.getState().loadSources())
  expect(notice(0)).toContain('甲离线')
  const cmd = createDataSourceContextCommands().find((c) => c.id === 'dataSource.testConnection')!
  const second = host.querySelectorAll('.project-panel-row')[1]
  act(() => {
    second.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
  })
  const target = useContextMenuStore.getState().target!
  expect(target).toMatchObject({ kind: 'data-source', sourceId: '乙' })
  await act(async () => {
    await expect(
      cmd.action({
        source: 'context-menu',
        target,
      }),
    ).rejects.toThrow('连接测试失败')
  })
  expect(notice(1)).toContain('乙离线')
  expect(notice(0)).not.toContain('离线')
})
it('连续保存后一笔失败仍可从侧栏打开第一笔，双击新建只写一次', async () => {
  const query = { sourceId: 'a', id: 'q', collection: 'items', query: {}, name: '已持久化' }
  const saved = { ...query, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
  const saveQuery = vi
    .fn()
    .mockResolvedValueOnce({ success: true, data: saved })
    .mockResolvedValueOnce(failed('第二次失败'))
    .mockResolvedValue({ success: true, data: { ...saved, id: 'new', name: '新增' } })
  vi.stubGlobal('cclinkStudio', {
    dataSource: {
      listSources: async () => ({ success: true, data: [{ id: 'a', name: '甲' }] }),
      saveQuery,
    },
  })
  await act(async () => root.render(<DataSourcesPanel />))
  const save = useDataSourceStore.getState().saveQuery
  await act(async () => {
    const first = save(query),
      second = save({ ...query, name: '后一次' })
    await expect(second).rejects.toThrow('第二次失败')
    expect(await first).toEqual(saved)
  })
  expect(host.textContent).toContain('已持久化')
  const draft = { ...query, id: undefined, name: '新增' }
  await act(async () => {
    await Promise.all([save(draft), save(draft)])
  })
  expect(saveQuery).toHaveBeenCalledTimes(3)
  expect(host.textContent).toContain('新增')
})

function typeField(placeholder: string, value: string) {
  const field = host.querySelector<HTMLInputElement>('input[placeholder="' + placeholder + '"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const connections: DataSourceConfig[] = Array.from({ length: 15 }, (_, index) => ({
  id: 'source-' + index,
  name: '连接' + index,
  scope: 'workspace',
  type: 'elasticsearch',
  endpoint: 'http://localhost:9200',
  readOnly: true,
  timeoutMs: 5000,
  maxRows: 100,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}))
async function showSources(api: Record<string, unknown>) {
  vi.stubGlobal('cclinkStudio', {
    dataSource: {
      listSources: async () => ({ success: true, data: connections }),
      listSavedQueries: async () => ({ success: true, data: [] }),
      ...api,
    },
    credentials: { listMetadata: async () => ({ success: true, metadata: [] }) },
  })
  await act(async () => root.render(<DataSourcesPanel configuration />))
}
it.each(['创建', '索引', '测试'])('后台列表和查询刷新不抢占%s错误', async (kind) => {
  let finish!: () => void
  const pending = () =>
    new Promise((resolve) => {
      finish = () => resolve(failed(kind + '失败'))
    })
  const listSources = vi.fn().mockResolvedValue({ success: true, data: connections })
  await showSources({
    listSources,
    createSource: pending,
    listCollections: pending,
    testConnection: pending,
  })
  if (kind === '创建') {
    typeField('名称', '新增')
    typeField('https://es.example.com', 'http://localhost:9200')
    await click('添加')
  } else if (kind === '测试') await click('测试连接')
  else await act(async () => host.querySelector<HTMLButtonElement>('.project-panel-row')!.click())
  const state = useDataSourceStore.getState
  const background = async () => {
    await Promise.all([state().loadSources(), state().loadSavedQueries()])
  }
  await act(background)
  expect(state().loading).toBe(true)
  await act(async () => finish())
  const card =
    kind === '创建'
      ? host.querySelector('form')!.parentElement!
      : host.querySelector('.project-panel-row')!.nextElementSibling!
  expect(card.querySelector('[role=alert]')?.textContent).toContain(kind + '失败')
  listSources.mockResolvedValueOnce(failed('列表离线'))
  await act(background)
  expect(card.textContent).toContain(kind + '失败')
  expect(state().error?.message).toBe(kind + '失败')
  expect(state().loading).toBe(false)
  await click('刷新')
  expect(host.textContent).not.toContain('列表离线')
  expect(card.textContent).toContain(kind + '失败')
  await click('清除操作错误')
  expect(host.textContent).not.toContain(kind + '失败')
})
it.each([true, false])('连接结果 %s 仅定位一次，编辑表单不会跳回首项', async (success) => {
  useDataSourceStore.getState().clearError()
  const scroll = vi.fn()
  const old = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = scroll
  try {
    await showSources({
      testConnection: async (sourceId: string) =>
        success ? { success: true, data: { sourceId, ok: true } } : failed('连接失败'),
    })
    await click('测试连接')
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(scroll.mock.contexts[0]).toBe(host.querySelector('.st-feedback'))
    for (const text of ['a', 'ab', 'abc']) typeField('名称', text)
    expect(scroll).toHaveBeenCalledTimes(1)
    await act(async () =>
      host
        .querySelectorAll<HTMLButtonElement>('.project-panel-row + .st-actions button')[1]
        .click(),
    )
    expect(scroll).toHaveBeenCalledTimes(2)
    expect(scroll.mock.contexts[1]).toBe(
      host
        .querySelectorAll('.project-panel-row')[1]
        .nextElementSibling!.querySelector('.st-feedback'),
    )
  } finally {
    HTMLElement.prototype.scrollIntoView = old
  }
})

const connected = (sourceId: string) => ({ success: true, data: { ok: true, sourceId } })
const store = useDataSourceStore.getState
const sourceRow = (index: number) =>
  host.querySelectorAll<HTMLButtonElement>('.project-panel-row')[index]

it.each(['create', 'list'])('来源 ID %s 不得把测试结果复制到固定区域', async (id) => {
  await showSources({
    listSources: async () => ({ success: true, data: [{ ...connections[0], id }] }),
    testConnection: async () => connected(id),
  })
  await click('测试连接')
  expect(sourceRow(0).nextElementSibling?.textContent).toContain('连接正常')
  expect(host.querySelectorAll('[role=status]')).toHaveLength(1)
})

it.each(['成功', '失败'])('同 ID 更换配置、删除后清除旧%s，未变化的配置继续显示', async (kind) => {
  const source = connections[0]
  let data = [source]
  const message = kind === '成功' ? '连接正常' : '旧连接不可用'
  await showSources({
    listSources: async () => ({ success: true, data: structuredClone(data) }),
    testConnection: async () => (kind === '成功' ? connected(source.id) : failed(message)),
  })
  await click('测试连接')
  const { endpoint, ...rest } = source
  data = [{ endpoint, ...rest }]
  await act(async () => store().loadSources())
  expect(host.textContent).toContain(message)
  await click('刷新')
  expect(host.textContent).toContain(message)
  data = [{ ...source, endpoint: 'http://localhost:9234', updatedAt: '2026-01-02T00:00:00Z' }]
  await act(async () => root.render(<DataSourcesPanel configuration key="changed" />))
  expect(host.textContent).toContain(data[0].endpoint)
  expect(host.textContent).not.toContain(message)
  await click('测试连接')
  expect(host.textContent).toContain(message)
  data = []
  await act(async () => store().loadSources())
  expect(host.textContent).toContain('还没有数据源')
  expect(host.textContent).not.toContain(message)
})

it.each(['成功', '失败'])('配置替换后拒绝迟到的%s回执并解锁', async (kind) => {
  const source = connections[0]
  let finish!: () => void
  let data = [source]
  await showSources({
    listSources: async () => ({ success: true, data }),
    testConnection: () =>
      new Promise((resolve) => {
        finish = () => resolve(kind === '成功' ? connected(source.id) : failed('旧测试失败'))
      }),
  })
  await click('测试连接')
  data = kind === '成功' ? [] : [{ ...source, authRef: 'new-credential' }]
  await act(async () => store().loadSources())
  // 配置即使在回执前恢复原值，也不能重新激活已经作废的测试。
  data = [source]
  await act(async () => store().loadSources())
  await act(async () => finish())
  expect(host.textContent).not.toMatch(/连接正常|旧测试失败/)
  expect(button('测试连接').disabled).toBe(false)
})

it.each([true, false])('列表与不同来源的查询错误各自恢复，设置视图 %s', async (configuration) => {
  const [a, b] = connections
  const ok = { success: true, data: [] }
  const listSources = vi.fn().mockResolvedValue({ success: true, data: [a, b] })
  const listSavedQueries = vi
    .fn()
    .mockResolvedValueOnce(failed('甲查询离线'))
    .mockResolvedValueOnce(failed('乙查询离线'))
    .mockResolvedValue(ok)
  await showSources({
    listSources,
    listSavedQueries,
    listCollections: async () => ok,
    testConnection: async () => connected(a.id),
  })
  if (!configuration) await act(async () => root.render(<DataSourcesPanel />))
  await act(async () => sourceRow(0).click())
  expect(host.textContent).toContain('甲查询离线')
  await act(async () => store().loadSavedQueries(b.id))
  expect(host.textContent).not.toContain('乙查询离线')
  expect(host.textContent).toContain('甲查询离线')
  listSources.mockResolvedValueOnce(failed('列表离线'))
  await act(async () => store().loadSources())
  await act(async () => store().loadSavedQueries(b.id))
  expect(host.textContent).toContain('甲查询离线')
  expect(host.textContent).toContain('列表离线')
  if (configuration) {
    await click('测试连接')
    expect(sourceRow(0).nextElementSibling?.textContent).toContain('连接正常')
    expect(host.textContent).toContain('甲查询离线')
  }
  await act(async () => sourceRow(0).click())
  expect(host.textContent).not.toContain('甲查询离线')
  expect(host.textContent).toContain('列表离线')
  await act(async () => store().loadSources())
  expect(host.textContent).not.toContain('列表离线')
  if (configuration) {
    await click('测试连接')
    expect(host.textContent).toContain('连接正常')
  }
})

it('同源已存查询重试成功后旧错误消失，测试回执可见', async () => {
  const ok = { success: true, data: [] }
  await showSources({
    listCollections: async () => ok,
    listSavedQueries: vi.fn().mockResolvedValueOnce(failed('查询暂不可用')).mockResolvedValue(ok),
    testConnection: async () => connected(connections[0].id),
  })
  await act(async () => sourceRow(0).click())
  expect(host.textContent).toContain('查询暂不可用')
  await act(async () => sourceRow(0).click())
  expect(host.textContent).not.toContain('查询暂不可用')
  await click('测试连接')
  expect(sourceRow(0).nextElementSibling?.textContent).toContain('连接正常')
})

const [alpha, beta, created] = connections
const ok = <T,>(data: T) => ({ success: true, data })
const query = { sourceId: alpha.id, id: 'saved', name: '甲的旧查询', collection: 'logs', query: {} }
const saved = { ...query, createdAt: alpha.createdAt, updatedAt: alpha.updatedAt }

it.each(['成功', '失败', '配置替换'])('侧栏右键测试甲，选中乙后甲返回%s', async (kind) => {
  const command = createDataSourceContextCommands().find(
    (c) => c.id === 'dataSource.testConnection',
  )!
  const commands = useCommandStore.getState()
  commands.registerCommands([command])
  const listSources = vi.fn().mockResolvedValue(ok([alpha, beta]))
  let finish!: () => void
  try {
    vi.stubGlobal('cclinkStudio', {
      dataSource: {
        listSources,
        listSavedQueries: async () => ok([]),
        listCollections: async () => ok([]),
        testConnection: () =>
          new Promise((resolve) => {
            finish = () => resolve(kind === '失败' ? failed('甲的凭证失效') : connected(alpha.id))
          }),
      },
    })
    await act(async () => root.render(<DataSourcesPanel />))
    act(() => {
      sourceRow(0).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    })
    const target = useContextMenuStore.getState().target!
    expect(target).toMatchObject({ sourceId: alpha.id })
    let outcome!: ReturnType<typeof commands.executeCommand>
    act(() => {
      outcome = commands.executeCommand(command.id, { source: 'context-menu', target })
    })
    await act(async () => sourceRow(1).click())
    expect(sourceRow(1).classList.contains('active')).toBe(true)
    if (kind === '配置替换') {
      listSources.mockResolvedValueOnce(ok([{ ...alpha, endpoint: 'http://localhost:9999' }, beta]))
      await act(async () => store().loadSources())
    }
    await act(async () => {
      finish()
      await outcome
    })
    const result = await outcome
    expect(result.ok).toBe(kind === '成功')
    if (kind === '成功') expect(useToastStore.getState().message).toContain('数据源连接正常')
    if (kind === '失败') expect(result.message).toContain('甲的凭证失效')
    expect(host.textContent).not.toContain('甲的凭证失效')
    await act(async () => root.render(<DataSourcesPanel configuration />))
    expect(sourceRow(1).classList.contains('active')).toBe(true)
    expect(sourceRow(1).nextElementSibling?.textContent).not.toMatch(/连接正常|甲的凭证失效/)
    expect(button('测试连接').disabled).toBe(false)
  } finally {
    commands.unregisterCommand(command.id)
    useToastStore.getState().dismiss()
  }
})

it.each(['缓存', '查询失败', '单源迟到', '全量迟到', '保存迟到', '排队写入'])(
  '移除后声明同一 ID 不复用旧来源的%s',
  async (kind) => {
    let data = [alpha]
    let finish!: () => void
    const delayed = () =>
      new Promise((resolve) => {
        finish = () => resolve(ok([saved]))
      })
    vi.stubGlobal('cclinkStudio', {
      dataSource: {
        listSources: async () => ok(data),
        listCollections: async () =>
          ok([{ sourceId: alpha.id, kind: 'index', name: '甲的旧索引' }]),
        listSavedQueries: vi
          .fn()
          .mockResolvedValueOnce(kind === '查询失败' ? failed('甲查询中断') : ok([saved]))
          .mockImplementation(delayed),
        saveQuery: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok(saved))
          }),
      },
    })
    await act(async () => root.render(<DataSourcesPanel />))
    await act(async () => sourceRow(0).click())
    expect(host.textContent).toContain(kind === '查询失败' ? '甲查询中断' : '甲的旧查询')
    let late: Promise<unknown> | undefined
    let queued: Promise<unknown> | undefined
    act(() => {
      if (kind === '单源迟到') late = store().loadSavedQueries(alpha.id)
      if (kind === '全量迟到') late = store().loadSavedQueries()
      if (kind === '保存迟到' || kind === '排队写入') late = store().saveQuery(query)
      if (kind === '排队写入') queued = store().saveQuery({ ...query, name: '排队查询' })
    })
    data = []
    await act(async () => store().loadSources())
    data = [{ ...alpha, name: '新连接' }]
    await act(async () => store().loadSources())
    if (late)
      await act(async () => {
        finish()
        if (queued) await expect(queued).rejects.toThrow('数据源已移除')
        await late
      })
    expect(host.textContent).toContain('新连接')
    expect(host.textContent).not.toMatch(/甲查询中断|甲的旧查询|甲的旧索引/)
    expect(store().savedQueriesBySourceId[alpha.id]).toBeUndefined()
    expect(store().queryErrors.has(alpha.id)).toBe(false)
  },
)

const actions = ['list', 'select', 'test', 'create', 'save'] as const
type SourceAction = (typeof actions)[number]
it.each(actions.flatMap((first) => actions.map((second) => ({ first, second }))))(
  '数据源交错 $first → $second',
  async ({ first, second }) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let pending: SourceAction | undefined
    const wait = async (kind: SourceAction) => {
      if (pending !== kind) return
      pending = undefined
      await gate
    }
    const listSources = vi.fn(async () => {
      const older = pending === 'list'
      await wait('list')
      return ok([alpha, { ...beta, name: older ? '早期列表' : beta.name }])
    })
    const test = vi.fn(async () => {
      await wait('test')
      return connected(alpha.id)
    })
    const create = vi.fn(async () => {
      await wait('create')
      return ok(created)
    })
    const save = vi.fn(async ({ name }: { name: string }) => {
      await wait('save')
      return ok({ ...saved, name })
    })
    await showSources({
      listSources,
      testConnection: test,
      createSource: create,
      saveQuery: save,
      listCollections: async (sourceId: string) => {
        await wait('select')
        return ok([{ sourceId, name: 'index-' + sourceId, kind: 'index' }])
      },
    })
    typeField('名称', created.name)
    typeField('https://es.example.com', created.endpoint)
    function execute(action: SourceAction, order: number) {
      switch (action) {
        case 'list':
          return store().loadSources()
        case 'select':
          return store().selectSource(order === 1 ? alpha.id : beta.id)
        case 'test':
          return store().testConnection(alpha.id)
        case 'create':
          return store().createSource({
            name: created.name,
            endpoint: created.endpoint,
            type: 'elasticsearch',
          })
        case 'save':
          return store().saveQuery({ ...query, name: '保存' + order })
      }
    }
    let one!: ReturnType<typeof execute>, two: ReturnType<typeof execute> | undefined
    pending = first
    act(() => {
      one = execute(first, 1)
    })
    expect(pending).toBeUndefined()
    const blocked = first !== 'save' && (second === 'test' || second === 'create')
    const serialized = first === 'save' && second === 'save'
    if (blocked) {
      const control = button(second === 'test' ? '测试连接' : '添加')
      expect(control.disabled).toBe(true)
      act(() => control.click())
    } else {
      await act(async () => {
        two = execute(second, 2)
        if (!serialized) await two
      })
    }
    if (serialized) expect(save).toHaveBeenCalledTimes(1)
    await act(async () => {
      release()
      await Promise.all([one, two])
    })
    const performed = blocked ? [first] : [first, second]
    expect(test).toHaveBeenCalledTimes(Number(performed.includes('test')))
    expect(create).toHaveBeenCalledTimes(Number(performed.includes('create')))
    for (const [order, action] of performed.entries()) {
      const result = await (order === 0 ? one : two)
      if (action === 'create') expect(result).toEqual(created)
      if (action === 'save') expect(result).toMatchObject({ name: '保存' + (order + 1) })
      if (action === 'test') expect(result).toBe(true)
    }
    const selected = second === 'select' ? beta : performed.includes('create') ? created : alpha
    expect(
      host.querySelector('.project-panel-row.active .project-panel-row-title')?.textContent,
    ).toBe(first === 'list' && second === 'select' ? '早期列表' : selected.name)
    expect(store().selectedSourceId).toBe(selected.id)
    if (performed.includes('create'))
      expect(host.querySelectorAll('.project-panel-row')).toHaveLength(3)
    if (first === 'list' && second === 'list') expect(host.textContent).not.toContain('早期列表')
    if (performed.includes('save'))
      expect(store().savedQueriesBySourceId[alpha.id]?.[0]?.name).toBe(
        second === 'save' ? '保存2' : '保存1',
      )
    if (second === 'select')
      expect(store().collectionsBySourceId[beta.id]?.[0]?.name).toBe('index-' + beta.id)
    if (performed.includes('test') && second !== 'select')
      expect(sourceRow(0).nextElementSibling?.textContent).toContain('连接正常')
    expect(button('测试连接').disabled).toBe(false)
  },
)
