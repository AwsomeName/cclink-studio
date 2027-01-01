// @vitest-environment jsdom
import { changeFixture } from '../remote-session/project-change-fixture'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import * as remoteCommand from '../remote-session/remote-session-command'
import { usePlanDrafts } from '../project-home/plan-draft'
import type { HubOverview } from '@shared/project-hub'
import { buildResearch } from '../project-hub/research-model'
import { useEditorStore } from '../../stores/editor-store'
import { HubDetails } from '../project-hub/HubDetails'
import * as hubContext from '../project-hub/hub-context'
import { localWorkspaceRef, remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { StudioHome } from './StudioHome'
import { draftKey, putDraft, readRemoteHome, useRemoteHomes } from './remote-home'
vi.mock('../../components/sidebar/FileTree', () => ({ openFileTreeNode: vi.fn() }))
vi.mock('./diary-files', () => ({ revealInFileTree: vi.fn() }))
const host = remoteWorkspaceRef({ endpointId: 'mac', workspaceId: '/w', path: '/w' }, 'codexhost')
const cc = remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'w1', path: '/w' })
const missing = {
  success: false,
  remoteError: { code: 'REMOTE_FILE_NOT_FOUND', message: '文件不存在' },
}
const original = useWorkspaceStore.getState()
const originalFiles = useEditorStore.getState().files
let root: ReturnType<typeof createRoot>
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  useWorkspaceStore.setState(original)
  usePlanDrafts.setState({ drafts: [] })
  useEditorStore.setState({ files: originalFiles })
  document.body.replaceChildren()
  useCodexHostSessionStore.setState({ links: {}, fileRevisions: {} })
  useRemoteHomes.setState({ drafts: {} })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function mount(ref = host) {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let file: string | undefined
  const remote = {
    readFile: vi.fn(async ({ path }: { path: string }) =>
      file === undefined || path !== '/w/STUDIO_HOME.md'
        ? missing
        : { success: true, file: { path, content: file, complete: true } },
    ),
    getStatus: vi.fn(async () => ({
      state: 'online',
      capabilities: { file: { read: true, create: ref === cc }, agent: { session: true } },
    })),
    createFile: vi.fn(async ({ content }: { content: string }) => {
      file = content
      return { success: true }
    }),
    preview: vi.fn(async () => ({
      success: true,
      value: { kind: 'text', text: file, complete: true },
    })),
  }
  const workspaceState = {
    draftRemoteHome: vi.fn(async () => '# 潮位\n\n预报\n'),
    homeFile: vi.fn(),
  }
  const api = {
    listSessions: vi.fn(async () => ({ success: true, value: { chatEnabled: true } })),
    createSession: vi.fn(),
    readSession: vi.fn(async () => ({ success: false })),
  }
  vi.stubGlobal('cclinkStudio', {
    projectChange: changeFixture(() => file),
    remote,
    workspaceState,
    codexHostWorkspace: api,
  })
  const el = document.createElement('div')
  root = createRoot(el)
  async function show(workspace = ref) {
    await act(async () => {
      useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
      root.render(
        <StudioHome
          key={workspaceRefKey(workspace)}
          workspace={workspace}
          name="测试"
          electronics={false}
        />,
      )
    })
  }
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent === name)
  const click = (name: string) => act(async () => button(name)!.click())
  await show()
  return {
    el,
    show,
    click,
    button,
    remote,
    api,
    workspaceState,
    write: (text: string) => {
      file = text
    },
  }
}
it('offers both actions, keeps separate remote drafts and never uses local file IPC', async () => {
  const { el, show, button, click, workspaceState, api, remote } = await mount()
  expect(button('编辑')).toBeUndefined()
  await click('AI 生成首页')
  expect(workspaceState.draftRemoteHome).toHaveBeenCalledWith(host, expect.any(String))
  expect(el.querySelector('textarea')?.value).toContain('预报')
  await show(cc)
  expect(el.querySelector('textarea')).toBeNull()
  await click('用模板创建')
  await show(host)
  expect(el.querySelector('textarea')?.value).toContain('预报')
  expect(workspaceState.homeFile).not.toHaveBeenCalled()
  expect(api.createSession).not.toHaveBeenCalled()
  expect(remote.createFile).not.toHaveBeenCalled()
})
const homeSession = {
  id: 's',
  name: '创建首页',
  serverId: cc.endpointId,
  workspaceId: cc.workspaceId,
  workspacePath: cc.path,
  status: 'idle' as const,
  createdAt: 1,
  updatedAt: 1,
  messageCount: 0,
  contextUsage: 0,
}

it('keeps the draft when the same device and project id return another directory', async () => {
  const { el, click, remote } = await mount(cc)
  vi.spyOn(useCclinkStore.getState(), 'createSession').mockResolvedValue({
    ...homeSession,
    workspacePath: '/elsewhere',
  })
  await click('用模板创建')
  const draft = el.querySelector('textarea')!.value
  await click('确认创建首页')
  expect(remote.createFile).not.toHaveBeenCalled()
  expect(el.querySelector('textarea')?.value).toBe(draft)
})

it('binds direct creation to the CCLink workspace, then verifies the returned file', async () => {
  const { el, click, remote } = await mount(cc)
  vi.spyOn(useCclinkStore.getState(), 'createSession').mockResolvedValue(homeSession)
  await click('用模板创建')
  const text = el.querySelector('textarea')!.value
  await click('确认创建首页')
  expect(remote.createFile).toHaveBeenCalledWith(
    expect.objectContaining({
      ref: cc,
      sessionId: 's',
      path: '/w/STUDIO_HOME.md',
      content: text,
      operationId: expect.any(String),
    }),
  )
  expect(el.textContent).toContain('内容与确认稿一致')
  expect(el.querySelector('textarea')).toBeNull()
})
it('does not send a creation request if the file has appeared since drafting', async () => {
  const { button, click, write, api, el } = await mount()
  await click('用模板创建')
  write('# 另一端')
  await click('确认创建首页')
  expect(button('查看已有首页')).toBeDefined()
  expect(el.querySelector('textarea')?.value).toContain('第一阶段')
  expect(api.createSession).not.toHaveBeenCalled()
})
it('retains the draft when another session creates a v2 home during editing', async () => {
  vi.useFakeTimers()
  const { click, button, write, el, api } = await mount()
  await click('用模板创建')
  const draft = el.querySelector('textarea')!.value
  write(draft.replace('第一阶段', '其他阶段'))
  await act(async () => vi.advanceTimersByTimeAsync(30000))
  expect(button('查看已有首页')).toBeDefined()
  expect(button('确认创建首页')).toBeUndefined()
  expect(el.querySelector('textarea')!.value).toBe(draft)
  expect(api.createSession).not.toHaveBeenCalled()
})
it('does not repeat a mutation after an unknown result', async () => {
  const { click, remote, button, write, el } = await mount(cc)
  vi.spyOn(useCclinkStore.getState(), 'createSession').mockResolvedValue(homeSession)
  remote.createFile.mockRejectedValueOnce(Error('timeout'))
  await click('用模板创建')
  await click('确认创建首页')
  expect(button('确认创建首页')).toBeUndefined()
  await click('重新读取')
  write(el.querySelector('textarea')!.value)
  await click('重新读取')
  expect(remote.createFile).toHaveBeenCalledTimes(1)
  expect(el.textContent).toContain('内容与确认稿一致')
})
it('verifies the byte-based preview when the Host line reader omits the trailing newline', async () => {
  const { remote, write, show, el } = await mount(cc)
  write('# 远程')
  putDraft(draftKey(host), { text: '# 远程\n', pending: 'verify', sessionId: 'th' })
  remote.preview.mockResolvedValue({
    success: true,
    value: { kind: 'text', text: '# 远程\n', complete: true },
  })
  await show(host)
  expect(el.textContent).toContain('内容与确认稿一致')
  expect(remote.preview).toHaveBeenCalledWith({ ref: host, path: '/w/STUDIO_HOME.md' })
})
it('recovers home immediately on reconnect or reset without reading a second brief or blaming the file', async () => {
  vi.useFakeTimers()
  const { remote, show, el, write, api } = await mount(cc)
  const store = useCodexHostSessionStore
  store.setState({ links: { mac: 'reconnecting' } })
  const remoteError = {
    code: 'REMOTE_TRANSPORT_UNAVAILABLE',
    message: '连接中断',
    layer: 'transport',
  }
  remote.readFile.mockClear().mockResolvedValueOnce({ success: false, remoteError })
  await show(host)
  expect(remote.readFile).toHaveBeenCalledTimes(1)
  expect(el.textContent).toContain('远程连接不可用')
  expect(el.textContent).not.toMatch(/文件格式|用模板创建/)
  write('# 恢复后的首页')
  await act(async () => store.setState({ links: { mac: 'online' } }))
  expect(el.textContent).toContain('恢复后的首页')
  expect(el.textContent).not.toContain('远程连接不可用')
  write('# 重置后的首页')
  await act(async () => store.setState({ fileRevisions: { other: 1 } }))
  expect(remote.readFile).toHaveBeenCalledTimes(2)
  await act(async () => store.setState({ fileRevisions: { mac: 1 } }))
  expect(el.textContent).toContain('重置后的首页')
  expect(api.createSession).not.toHaveBeenCalled()
})
it('expires the verification message when the next read goes offline', async () => {
  vi.useFakeTimers()
  const { remote, write, show, el } = await mount(cc)
  write('# 已核对')
  putDraft(draftKey(host), { text: '# 已核对', pending: 'verify' })
  await show(host)
  expect(el.textContent).toContain('内容与确认稿一致')
  remote.readFile.mockRejectedValueOnce(Error('offline'))
  await act(async () => vi.advanceTimersByTimeAsync(30000))
  expect(el.textContent).toContain('当前显示上次读取的内容')
  expect(el.textContent).not.toContain('内容与确认稿一致')
})
it('never treats a missing workspace or an incomplete read as a missing file', async () => {
  const { remote } = await mount()
  remote.readFile.mockResolvedValueOnce({
    success: false,
    remoteError: { code: 'REMOTE_WORKSPACE_NOT_FOUND', message: '项目不存在' },
  })
  await expect(readRemoteHome(host)).rejects.toThrow()
  remote.readFile.mockResolvedValueOnce({
    success: true,
    file: { path: '/w/STUDIO_HOME.md', content: '', complete: false },
  })
  await expect(readRemoteHome(host)).rejects.toThrow()
})
it('keeps the template available when chat consent is cancelled', async () => {
  const { api, click, button, workspaceState } = await mount()
  api.listSessions.mockResolvedValue({ success: true, value: { chatEnabled: false } })
  await click('AI 生成首页')
  expect(button('确认开启并发送')?.disabled).toBe(true)
  await click('取消')
  expect(workspaceState.draftRemoteHome).not.toHaveBeenCalled()
  await click('用模板创建')
  expect(button('确认创建首页')).toBeDefined()
  expect(api.createSession).not.toHaveBeenCalled()
})
it('retains the draft if a remote thread stops without creating the file', async () => {
  const { api, show, el, button } = await mount(cc)
  api.readSession.mockResolvedValue({
    success: true,
    value: {
      session: { id: 'th', machineId: 'mac', workspacePath: '/w' },
      interactions: [],
      turns: [{ state: 'interrupted' }],
    },
  } as never)
  putDraft(draftKey(host), { text: '# 未提交', pending: 'verify', sessionId: 'th' })
  await show(host)
  expect(el.querySelector('textarea')?.value).toBe('# 未提交')
  expect(button('确认创建首页')?.disabled).toBe(false)
  expect(el.textContent).toContain('尚未创建首页')
})

it('reads the project rules through the same remote workspace and degrades to a table on failure', async () => {
  vi.useFakeTimers()
  const { remote, show, write, el } = await mount(cc)
  write('# 站点\n\n## 动态\n\n| 类别 | 数量 |\n| --- | --- |\n| 新闻 | 2 |')
  const read = remote.readFile.getMockImplementation()!
  remote.readFile.mockImplementation(async ({ path }) =>
    path === '/w/STUDIO_HOME.rules.md'
      ? {
          success: true,
          file: {
            path,
            complete: true,
            content:
              '| 页签 | 小节 | 内容 | 显示为 |\n| --- | --- | --- | --- |\n| 动态 | * | 表格 | 卡片 |',
          },
        }
      : read({ path }),
  )
  await show(host)
  expect(remote.readFile).toHaveBeenCalledWith({ ref: host, path: '/w/STUDIO_HOME.rules.md' })
  expect(el.querySelector('.ph-cards')?.textContent).toContain('新闻')
  remote.readFile.mockImplementation(async ({ path }) => {
    if (path.endsWith('.rules.md')) throw Error('offline')
    return read({ path })
  })
  await act(async () => vi.advanceTimersByTimeAsync(30000))
  expect(el.querySelector('table')?.textContent).toContain('新闻')
  expect(el.textContent).toContain('已用默认展示')
})

it('does not flag remote v2 relative evidence links as missing when remote stat is unavailable', async () => {
  const { show, write, el } = await mount(cc)
  write(
    [
      '---',
      'schema: studio-home/v2',
      'project: demo',
      'updated: 2026-12-28',
      'phase: 开发',
      '---',
      '',
      '# Demo',
      '',
      '远程工作台测试。',
      '',
      '## 研发进度',
      '',
      '| ID | 工作项 | 类别 | 优先级 | 状态 | 下一步 | 依据 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| W1 | 远程项目测试 | 工作 | P1 | 进行中 | 验证链接不误报缺失。 | [文档](docs/README.md) |',
      '',
      '## 质量与风险',
      '',
      '### 测试',
      '',
      '| 日期 | ID | 结果 | 范围与结论 | 依据 |',
      '| --- | --- | --- | --- | --- |',
      '| 2026-12-28 | W1 | 部分通过 | 仅远程读取。 | [记录](docs/testing/sample.md) |',
    ].join('\n'),
  )
  await show(host)
  expect(el.textContent).toContain('远程项目测试')
  expect(el.textContent).not.toContain('依据缺失或不可用')
})

const planSource = `---
schema: studio-home/v2
project: demo
updated: 2026-12-23
---
# Demo
简介
## 项目概览
## 未来规划
### 待排期 · 检查 · 当前
- 一
- [ ] 二
**验收** 完成
### 待排期 · 发布
- 三
**验收** 下载
`
function setupPlan() {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  const find = (name: string) =>
    [...el.querySelectorAll('button')].find(
      (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    )
  const get = <T extends HTMLElement = HTMLButtonElement>(selector: string) =>
    el.querySelector<T>(selector)!
  const click = (name: string) => act(async () => find(name)!.click())
  const write = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const key = (field: HTMLElement, key: string, props: KeyboardEventInit = {}) =>
    act(async () => {
      field.focus()
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...props }),
      )
    })
  return { el, find, get, click, write, key }
}
async function localPlan(initial = planSource) {
  const ui = setupPlan()
  let disk: string | null = initial
  const read = vi.fn(async () =>
    disk === null ? { status: 'missing' } : { status: 'read', text: disk.replace(/^\uFEFF/, '') },
  )
  const snapshot = vi.fn(async () => ({ content: disk, hash: 'hash:' + disk }))
  const save = vi.fn(
    async ({ content, expectedHash }: { content: string; expectedHash: string }) => {
      expect(expectedHash).toBe('hash:' + disk)
      disk = content
      return { status: 'saved', snapshot: { content } }
    },
  )
  let change: (path: string) => void
  const onBriefChanged = (cb: typeof change) => {
    change = cb
    return () => {}
  }
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { homeFile: read, onBriefChanged },
    fs: { readTextDocument: snapshot, saveTextDocument: save },
  })
  const show = (path = '/a') =>
    act(async () => {
      const workspace = localWorkspaceRef(path)
      useWorkspaceStore.setState((s) => ({
        activeWorkspaceRef: workspace,
        generation: s.generation + 1,
      }))
      root.render(<StudioHome key={path} workspace={workspace} name="测试" electronics={false} />)
    })
  await show()
  const job = (i = 0) => ui.el.querySelectorAll<HTMLButtonElement>('.task-item')[i]
  const mouse = (i: number, detail = 1) =>
    act(async () => {
      job(i).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
      if (detail === 2) job(i).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail }))
    })
  const field = (i = 0) => ui.el.querySelectorAll<HTMLInputElement>('.notepad-input')[i]
  const add = () => ui.get<HTMLInputElement>('[aria-label="新增事项"]')
  const external = (text: string | null) =>
    act(async () => {
      disk = text
      change('/a')
    })
  return {
    ...ui,
    read,
    save,
    snapshot,
    show,
    mouse,
    job,
    field,
    add,
    external,
    disk: () => disk,
    setDisk: (text: string) => {
      disk = text
    },
  }
}
it('delays a mouse toggle, verifies exact bytes and undoes a legacy line including BOM', async () => {
  vi.useFakeTimers()
  const source = '\uFEFF' + planSource.replaceAll('\n', '\r\n')
  const t = await localPlan(source)
  await t.mouse(0)
  expect(t.save).not.toHaveBeenCalled()
  await act(async () => vi.advanceTimersByTimeAsync(250))
  expect(t.save).toHaveBeenCalledTimes(1)
  expect(t.disk()).toBe(source.replace('- 一', '- [x] 一'))
  expect(t.job().getAttribute('aria-checked')).toBe('true')
  expect(t.get('.stage-progress').textContent).toBe('1/2')
  await t.click('撤销')
  expect(t.disk()).toBe(source)
  await act(async () => t.job().click())
  expect(t.save).toHaveBeenCalledTimes(3)
  t.setDisk(source + '\n')
  await t.click('撤销')
  expect(t.save).toHaveBeenCalledTimes(3)
  expect(t.el.textContent).toContain('未覆盖')
})
function pauseWrite(t: Awaited<ReturnType<typeof localPlan>>) {
  const save = t.save.getMockImplementation()!
  let finish!: () => void
  t.save.mockImplementationOnce(async (input) => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    return save(input)
  })
  return () => finish()
}

it.each([false, true])(
  'restores exact bytes before editing on a slow double click (write pending %s)',
  async (pending) => {
    vi.useFakeTimers()
    const source = '\uFEFF' + planSource.replaceAll('\n', '\r\n')
    const t = await localPlan(source)
    const finish = pending ? pauseWrite(t) : undefined
    await t.mouse(0)
    await act(async () => vi.advanceTimersByTimeAsync(330))
    expect(t.save).toHaveBeenCalledTimes(1)
    if (!pending) expect(t.disk()).toBe(source.replace('- 一', '- [x] 一'))
    await t.mouse(0, 2)
    if (finish) {
      expect(t.field()).toBeUndefined()
      await act(async () => finish())
    }
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(t.disk()).toBe(source)
    expect(t.save).toHaveBeenCalledTimes(2)
    expect(t.job().getAttribute('aria-checked')).toBe('false')
    expect(document.activeElement).toBe(t.field())
    expect(usePlanDrafts.getState().drafts[0].base).toBe(source)
    await t.write(t.add(), '补充')
    await t.click('保存到 STUDIO_HOME.md')
    expect(t.disk()).toBe(source.replace('- [ ] 二', '- [ ] 二\r\n- [ ] 补充'))
  },
)

it.each(['external', 'hash', 'write'])(
  'refuses to edit after a slow double click if restoration fails (%s)',
  async (reason) => {
    vi.useFakeTimers()
    const t = await localPlan()
    await t.mouse(0)
    await act(async () => vi.advanceTimersByTimeAsync(330))
    if (reason === 'external') t.setDisk(t.disk() + '外部变更\n')
    if (reason === 'hash') t.save.mockResolvedValueOnce({ status: 'conflict' } as never)
    if (reason === 'write') t.save.mockRejectedValueOnce(Error('只读文件'))
    const latest = t.disk()
    await t.mouse(0, 2)
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(t.save).toHaveBeenCalledTimes(reason === 'external' ? 1 : 2)
    expect(t.disk()).toBe(latest)
    expect(t.field()).toBeUndefined()
    expect(t.get('.plan-banner').textContent).toContain('还原')
    expect(usePlanDrafts.getState().drafts).toHaveLength(0)
  },
)

it.each([0, 330])(
  'waits for A and edits B against the verified A version after %i ms',
  async (delay) => {
    vi.useFakeTimers()
    const t = await localPlan()
    const finish = pauseWrite(t)
    await t.mouse(0)
    await t.mouse(1)
    await act(async () => vi.advanceTimersByTimeAsync(delay))
    await t.mouse(1, 2)
    expect(t.field()).toBeUndefined()
    await act(async () => finish())
    await act(async () => vi.advanceTimersByTimeAsync(500))
    const afterA = planSource.replace('- 一', '- [x] 一')
    expect(t.disk()).toBe(afterA)
    expect(document.activeElement).toBe(t.field(1))
    expect(usePlanDrafts.getState().drafts[0].base).toBe(afterA)
    expect(t.job(1).getAttribute('aria-checked')).toBe('false')
    expect(t.save).toHaveBeenCalledTimes(1)
  },
)

it.each(['switch', 'unmount'])('abandons pending double-click editing on %s', async (reason) => {
  vi.useFakeTimers()
  const t = await localPlan()
  const finish = pauseWrite(t)
  await t.mouse(0)
  await act(async () => vi.advanceTimersByTimeAsync(330))
  await t.mouse(0, 2)
  if (reason === 'switch') await t.show('/b')
  else await act(async () => root.render(null))
  await act(async () => finish())
  expect(t.save).toHaveBeenCalledTimes(1)
  expect(usePlanDrafts.getState().drafts).toHaveLength(0)
})

it('flushes an earlier click and serializes a second while the first write is pending', async () => {
  vi.useFakeTimers()
  const t = await localPlan()
  const finish = pauseWrite(t)
  await t.mouse(0)
  await t.mouse(1)
  expect(t.save).toHaveBeenCalledTimes(1)
  await act(async () => vi.advanceTimersByTimeAsync(250))
  expect(t.save).toHaveBeenCalledTimes(1)
  expect(t.find('撤销')).toBeUndefined()
  await act(async () => finish())
  expect(t.save).toHaveBeenCalledTimes(2)
  expect(t.disk()).toContain('- [x] 一\n- [x] 二')
  expect(t.get('.stage-progress').textContent).toBe('2/2')
})
it('double click enters editing, handles composition, focus, list operations, both views and scoped save', async () => {
  vi.useFakeTimers()
  const t = await localPlan()
  await t.mouse(1)
  await t.mouse(1, 2)
  await act(async () => vi.advanceTimersByTimeAsync(400))
  expect(t.save).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(t.field(1))
  expect(t.find('调整日期')).toBeUndefined()
  await t.key(t.field(), 'Enter', { isComposing: true })
  await t.key(t.field(), 'Escape', { keyCode: 229 })
  expect(t.field(2)).toBeUndefined()
  await t.key(t.field(), 'Enter')
  expect(document.activeElement).toBe(t.field(1))
  await t.key(t.field(1), 'Backspace', { isComposing: true })
  expect(t.field(2).value).toBe('二')
  await t.key(t.field(1), 'Backspace')
  expect(document.activeElement).toBe(t.field())
  await t.click('下移')
  expect(t.field().value).toBe('二')
  await t.click('删除此条')
  expect(t.field().value).toBe('一')
  expect(t.job(1).disabled).toBe(true)
  await act(async () => t.job().click())
  expect(t.save).not.toHaveBeenCalled()
  await t.click('纯文本 (Markdown)')
  const md = t.get<HTMLTextAreaElement>('.notepad-textarea')
  expect(md.value).toBe('- [x] 一')
  await t.write(md, md.value + '\n新增')
  await t.click('清单视图')
  expect(t.field(1).value).toBe('新增')
  await t.write(t.add(), '未按回车')
  await t.write(t.get<HTMLTextAreaElement>('.notepad-meta textarea'), '验收\n成功')
  await t.write(t.get<HTMLInputElement>('.notepad-meta input'), '2027-02-01')
  await t.key(t.get('.ph-nav button'), 's', { ctrlKey: true })
  expect(t.save).not.toHaveBeenCalled()
  await t.key(t.add(), 's', { metaKey: true })
  expect(t.disk()).toContain(
    '### 2027-02-01 · 检查 · 当前\n- [x] 一\n- [ ] 新增\n- [ ] 未按回车\n**验收** 验收 成功',
  )
  expect(t.save).toHaveBeenCalledTimes(1)
  expect(t.find('调整日期')).toBeDefined()
})
it('guards refresh, cancellation and stage changes across tabs and protects drafts on a read failure', async () => {
  const t = await localPlan()
  await t.click('＋ 记一条新事项…')
  expect(document.activeElement).toBe(t.add())
  await t.write(t.add(), '草稿')
  await t.click('全部规划')
  expect(t.add().value).toBe('草稿')
  await act(async () => t.get('.ph-time li:last-child > button').click())
  await t.click('继续编辑')
  await t.key(t.add(), 'Escape')
  await t.click('继续编辑')
  await t.click('刷新')
  await t.click('继续编辑')
  await t.click('刷新')
  t.read.mockRejectedValueOnce(Error('offline'))
  await t.click('放弃修改并刷新')
  expect(t.el.textContent).toContain('刷新失败')
  expect(t.add().value).toBe('草稿')
  await t.click('项目概览')
  await t.click('刷新')
  await t.click('放弃修改并刷新')
  expect(t.find('编辑')).toBeDefined()
  expect(t.save).not.toHaveBeenCalled()
})
it.each(['hash', 'editor', 'changed', 'receipt'])(
  'keeps drafts after a failed save (%s)',
  async (reason) => {
    const t = await localPlan()
    await t.click('编辑')
    await t.write(t.field(), '手稿')
    if (reason === 'hash') t.save.mockResolvedValueOnce({ status: 'conflict' } as never)
    if (reason === 'editor')
      useEditorStore.setState({ files: { '/a/STUDIO_HOME.md': { dirty: true } as never } })
    if (reason === 'changed') t.setDisk(planSource + '\n')
    if (reason === 'receipt') t.read.mockResolvedValueOnce({ status: 'read', text: planSource })
    await t.click('保存到 STUDIO_HOME.md')
    expect(t.save).toHaveBeenCalledTimes(['hash', 'receipt'].includes(reason) ? 1 : 0)
    expect(t.field().value).toBe('手稿')
    expect(t.get('.plan-banner').textContent).toContain(
      reason === 'editor' ? '编辑器' : reason === 'receipt' ? '核对' : '未覆盖',
    )
    expect(t.el.textContent).not.toContain('已保存并回读')
    if (reason !== 'editor') expect(t.find('复制当前草稿')).toBeDefined()
  },
)
it('keeps the base and unsent text across workspace switches, renames, parse errors and deletion', async () => {
  const t = await localPlan()
  vi.stubGlobal('navigator', {
    clipboard: { writeText: vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue(undefined) },
  })
  await t.click('编辑')
  await t.write(t.add(), '重要草稿')
  await t.show('/b')
  expect(t.add()).toBeNull()
  await t.show()
  for (const text of [
    planSource.replace('检查', '新名称'),
    planSource.replace('**验收** 完成', ''),
    null,
  ]) {
    await t.external(text)
    expect(t.add().value).toBe('重要草稿')
    expect(t.find('保存到 STUDIO_HOME.md')?.disabled).toBe(true)
    expect(t.find('复制当前草稿')).toBeDefined()
  }
  await t.click('复制当前草稿')
  expect(t.el.textContent).toContain('复制失败')
  await t.click('复制当前草稿')
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('重要草稿'))
  await t.external(planSource)
  await t.key(t.add(), 's', { ctrlKey: true })
  expect(t.disk()).toContain('- [ ] 重要草稿')
})
it('preserves adjustment and reorders stages without changing the current mark', async () => {
  const t = await localPlan()
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag) => {
    const node = create(tag)
    if (node instanceof HTMLDialogElement)
      Object.assign(node, { showModal: vi.fn(), close: vi.fn() })
    return node
  })
  await act(async () => t.get('.ph-time li:last-child > button').click())
  await t.click('调整日期')
  await t.write(t.get<HTMLInputElement>('input[type=date]'), '2027-01-01')
  await t.click('保存改期')
  expect(t.disk()).toBe(planSource.replace('待排期 · 发布', '2027-01-01 · 发布'))
  expect(t.get('.ph-time li:first-child button').getAttribute('aria-pressed')).toBe('true')
})
async function remotePlan(initial = planSource) {
  const t = await mount()
  t.write(initial)
  await t.show(cc)
  await t.show(host)
  const jobs = () => t.el.querySelectorAll<HTMLButtonElement>('.task-item')
  const toggle = (i: number) => act(async () => jobs()[i].click())
  return { ...t, jobs, toggle }
}
it('collects remote edits across stages and sends them in one verified save', async () => {
  const t = await remotePlan()
  let done!: () => void
  const wait = vi.spyOn(remoteCommand, 'waitForRemote').mockReturnValue(
    new Promise<undefined>((resolve) => {
      done = () => resolve(undefined)
    }),
  )
  const send = vi
    .spyOn(remoteCommand, 'dispatchRemote')
    .mockImplementation(async (_ref, _target, _text, _check, record, submitted) => {
      submitted()
      record('thread', 'turn')
    })
  expect(t.el.textContent).not.toContain('远程只读')
  await t.toggle(0)
  await t.toggle(2)
  expect(send).not.toHaveBeenCalled()
  expect(t.jobs()[0].getAttribute('aria-checked')).toBe('true')
  expect(t.jobs()[2].getAttribute('aria-checked')).toBe('true')
  expect(t.el.textContent).toContain('未保存')
  await t.click('保存 (⌘S)')
  await act(async () => {
    await vi.waitFor(() => expect(wait).toHaveBeenCalled())
  })
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][2]).toContain('node -e ')
  expect(t.button('查看会话')).toBeDefined()
  // The wait survives leaving and reopening the project, and cannot be submitted twice.
  await t.show(cc)
  await t.show(host)
  expect(t.el.textContent).toContain('远端 Agent 正在写入')
  expect([...t.jobs()].every((b) => b.disabled)).toBe(true)
  const saved = planSource.replace('- 一', '- [x] 一').replace('- 三', '- [x] 三')
  t.write(saved)
  await act(async () => done())
  expect(usePlanDrafts.getState().drafts).toEqual([])
  expect(t.el.textContent).not.toContain('远端 Agent 正在写入')
  expect(t.jobs()[2].getAttribute('aria-checked')).toBe('true')
  expect(t.workspaceState.homeFile).not.toHaveBeenCalled()
})
it.each(['refused', 'untouched', 'changed', 'early'])(
  'keeps the remote draft unless the file was really written (%s)',
  async (reason) => {
    const t = await remotePlan()
    const send = vi
      .spyOn(remoteCommand, 'dispatchRemote')
      .mockImplementation(async (_ref, _target, _text, _check, record, submitted) => {
        if (reason === 'refused') throw Error('请先选择算力位')
        submitted()
        record('thread')
        if (reason === 'changed') t.write(planSource.replace('[ ] 二', '[ ] 远端更新'))
      })
    vi.spyOn(remoteCommand, 'waitForRemote').mockResolvedValue(undefined)
    await t.toggle(0)
    if (reason === 'early') t.write(planSource.replace('[ ] 二', '[ ] 远端更新'))
    await t.click('保存 (⌘S)')
    const message = {
      refused: '请先选择算力位',
      untouched: '远端未写入',
      changed: '不一致',
      early: '未覆盖',
    }[reason]
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(t.el.textContent).toContain(message)
    })
    expect(send).toHaveBeenCalledTimes(reason === 'early' ? 0 : 1)
    expect(usePlanDrafts.getState().drafts).toHaveLength(1)
    expect(t.jobs()[0].getAttribute('aria-checked')).toBe('true')
  },
)
it('routes read-only Hub refresh to the snapshot action', async () => {
  const t = setupPlan()
  const load = vi.fn(async () => {})
  vi.spyOn(hubContext, 'useHub').mockReturnValue({
    focus: '项目概览',
    load,
  } as unknown as ReturnType<typeof hubContext.useHub>)
  const source = 'projects/demo/STUDIO_HOME.md'
  const data: HubOverview = {
    documents: { [source]: planSource },
    readAt: 1,
    directory: '',
    issues: [],
    files: [source],
    posts: [],
    changes: [],
    projects: [{ id: 'demo', repo: null, scope: '测试', state: 'unlinked' }],
  }
  const p = buildResearch(data).projects[0]
  await act(async () =>
    root.render(<HubDetails p={p} data={data} personalHidden={false} move={vi.fn()} />),
  )
  expect(t.el.textContent).toContain('Hub 快照只读')
  expect(t.find('编辑')).toBeUndefined()
  expect(t.find('复制 Markdown')).toBeDefined()
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  await t.click('复制 Markdown')
  expect(writeText).toHaveBeenCalledWith(planSource.slice(planSource.indexOf('## 未来规划')))
  expect(t.get('.task-item').disabled).toBe(true)
  await t.click('刷新')
  expect(load).toHaveBeenCalledWith('refresh')
})

it('blocks duplicate saves and never writes through a changed workspace generation', async () => {
  const t = await localPlan()
  await t.click('编辑')
  await t.write(t.add(), 'A 项目')
  const original = t.snapshot.getMockImplementation()!
  let finish!: () => void
  t.snapshot.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    return original()
  })
  await t.key(t.add(), 's', { ctrlKey: true })
  expect(t.find('保存到 STUDIO_HOME.md')!.disabled).toBe(true)
  await t.key(t.add(), 's', { metaKey: true })
  expect(t.snapshot).toHaveBeenCalledTimes(2)
  await t.show('/b')
  await t.click('编辑')
  await t.write(t.add(), 'B 项目')
  await act(async () => finish())
  expect(t.save).not.toHaveBeenCalled()
  expect(t.add().value).toBe('B 项目')
  await t.show()
  expect(t.add().value).toBe('A 项目')
})
it('preserves the second click even when the previous write finishes during the click delay', async () => {
  vi.useFakeTimers()
  const t = await localPlan()
  await t.mouse(0)
  await t.mouse(1)
  expect(t.save).toHaveBeenCalledTimes(1)
  await act(async () => vi.advanceTimersByTimeAsync(250))
  expect(t.save).toHaveBeenCalledTimes(2)
  expect(t.disk()).toContain('- [x] 一\n- [x] 二')
  await t.click('撤销')
  expect(t.disk()).toContain('- [x] 一\n- [ ] 二')
})
it('never acknowledges a failed checkbox write and keeps global save inside the editor', async () => {
  const t = await localPlan()
  t.save.mockRejectedValueOnce(Error('写入失败'))
  await act(async () => t.job().click())
  expect(t.job().getAttribute('aria-checked')).toBe('false')
  expect(t.get('.plan-banner').textContent).toContain('写入失败')
  expect(t.find('撤销')).toBeUndefined()
  await t.click('编辑')
  await t.write(t.add(), '编辑中')
  const global = vi.fn()
  window.addEventListener('keydown', global)
  try {
    await t.key(t.add(), 's', { ctrlKey: true })
    expect(global).not.toHaveBeenCalled()
    expect(t.disk()).toContain('编辑中')
    await t.key(t.get('.ph-nav button'), 's', { ctrlKey: true })
    expect(global).toHaveBeenCalledOnce()
  } finally {
    window.removeEventListener('keydown', global)
  }
})
