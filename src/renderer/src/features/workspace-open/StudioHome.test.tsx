// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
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
let root: ReturnType<typeof createRoot>
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  useWorkspaceStore.setState(original)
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
  vi.stubGlobal('cclinkStudio', { remote, workspaceState, codexHostWorkspace: api })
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
