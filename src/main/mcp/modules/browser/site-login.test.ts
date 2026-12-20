import { describe, expect, it, vi } from 'vitest'
import { BrowserTaskRuntime } from '../../../browser/browser-task-runtime'
import { BrowserToolModule } from './index'
import { interactiveBrowserWorkspace } from './site-login'
import type { SiteLoginBinding } from '../../../../shared/web-resources/web-resource-types'

const workspaceKey = '/test'
const origin = 'https://register.example.com'
const url = origin + '/list?q=private'
const context = {
  conversationId: 'chat',
  agentRunId: 'run',
  workspaceKey,
  trustedWorkspace: { kind: 'local' as const, rootPath: workspaceKey, workspaceKey },
}
const saved: SiteLoginBinding = { kind: 'account', accountId: 'A', browserProfileId: 'profile' }
const draft: SiteLoginBinding = { kind: 'draft', draftId: 'D', browserProfileId: 'profile' }
const choice: SiteLoginBinding = {
  kind: 'choose',
  accounts: [
    { id: 'A', label: '主账号', origin },
    { id: 'B', label: '运营账号', origin },
  ],
}
function setup(binding: SiteLoginBinding) {
  const tasks = new BrowserTaskRuntime({
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as never)
  let current = 'about:blank'
  const profiles = new Map<string, { profileId: string; accountId?: string; draftId?: string }>()
  const manager = {
    getHostWorkspaceKey: vi.fn(() => workspaceKey),
    getViewWorkspaceKey: () => workspaceKey,
    isAgentCreatedTab: (id: string) => profiles.has(id),
    getViewAccountId: (id: string) => profiles.get(id)?.accountId ?? null,
    getViewProfileId: (id: string) => profiles.get(id)?.profileId,
    getAgentBlankDraftId: (id: string) => (id === 'first' ? profiles.get(id)?.draftId : undefined),
    getDraftAdoptionProfileId: (id: string) => profiles.get(id)?.profileId,
    getCurrentURL: () => current,
    getTitle: () => '用户中心',
    chooseAgentSiteAccount: vi.fn(async (): Promise<string | undefined> => 'A'),
    openWorkspaceTab: vi.fn(
      async (_key: string, initial: string, _signal: unknown, ref: { profileId: string }) => {
        const id = profiles.size ? 'second' : 'first'
        profiles.set(id, ref)
        current = initial
        return id
      },
    ),
    navigate: vi.fn(async (id: string, destination: string) => {
      expect(tasks.getActiveTaskForTab(id)?.correlation?.accountId).toBe(
        profiles.get(id)?.accountId,
      )
      current = destination
    }),
    ensurePlaywrightPage: vi.fn(),
    closeAgentView: vi.fn(async (id: string) => {
      profiles.delete(id)
    }),
  }
  const service = {
    beginDraft: vi.fn(async () => ({
      success: true,
      data: { draftId: 'blank', browserProfileId: 'empty' },
    })),
    resolveSiteLogin: vi.fn(async (_id: string, input: { selectedAccountId?: string }) => ({
      success: true,
      data: input.selectedAccountId ? saved : binding,
    })),
    resolveAccountIdByProfile: (p: string) =>
      p === 'profile' && binding.kind !== 'draft' ? 'A' : null,
    resolveLaunch: vi.fn(() => ({
      success: true,
      data: { browserProfileId: 'profile', entryUrl: origin + '/home' },
    })),
    cancelDraft: vi.fn(),
  }
  const page = { isClosed: () => false, url: vi.fn(() => current), waitForURL: vi.fn() }
  const bridge = { getPageById: () => page, switchToPage: vi.fn() }
  const tools = new BrowserToolModule(
    bridge as never,
    tasks,
    manager as never,
    service as never,
    null,
    null,
    async () => 'project',
  )
  return { tasks, manager, service, tools, page }
}
describe('未挂载时按项目站点解析 Agent 登录', () => {
  it('首个页面提交晚于 Electron 时等待原绑定页面，不重复导航', async () => {
    const { tools, manager, page } = setup(draft)
    page.url.mockReturnValueOnce('about:blank')
    await tools.execute('browser_new_tab', { url }, context)
    expect(page.waitForURL).toHaveBeenCalledOnce()
    expect(manager.navigate).toHaveBeenCalledExactlyOnceWith('first', url)
  })

  it('先打开其他站点再新建目标页时解析目标站点默认登录', async () => {
    const { tools, service, manager } = setup(saved)
    service.resolveSiteLogin.mockResolvedValueOnce({
      success: true,
      data: { kind: 'draft', draftId: 'search', browserProfileId: 'search-profile' },
    })
    await tools.execute('browser_navigate', { url: 'https://search.test/' }, context)
    await tools.execute('browser_new_tab', { url }, context)
    expect(manager.getViewProfileId('first')).toBe('search-profile')
    expect(manager.getViewAccountId('second')).toBe('A')
    expect(manager.closeAgentView).not.toHaveBeenCalled()
  })
  it.each(['browser_navigate', 'browser_new_tab'])(
    '%s 在首次请求前绑定已保存账号且仅导航一次',
    async (name) => {
      const { manager, service, tasks, tools } = setup(saved)
      await tools.execute(name, { url, profileId: 'forged', accountId: 'B' }, context)
      expect(service.resolveSiteLogin).toHaveBeenCalledWith('project', {
        origin,
        blankDraftId: undefined,
      })
      expect(manager.openWorkspaceTab).toHaveBeenCalledWith(
        workspaceKey,
        'about:blank',
        undefined,
        { profileId: 'profile', accountId: 'A' },
        false,
      )
      expect(manager.navigate).toHaveBeenCalledExactlyOnceWith('first', url)
      const task = tasks.getActiveTaskForConversation('chat')!
      expect(task.correlation).toMatchObject({
        profileId: 'profile',
        accountId: 'A',
        allowedOrigins: [origin],
      })
      expect(tasks.listActionLogs(task.id)).toMatchObject([
        { action: name === 'browser_new_tab' ? 'newTab' : 'navigate', status: 'succeeded' },
      ])
    },
  )
  it.each([draft, saved])('空白页首次导航复用 $kind ，清理专属的空白草稿', async (login) => {
    const { tools, service, manager } = setup(login)
    await tools.execute('browser_new_tab', {}, context)
    await tools.execute('browser_navigate', { url }, context)
    expect(service.resolveSiteLogin).toHaveBeenCalledWith('project', {
      origin,
      blankDraftId: 'blank',
    })
    expect(manager.closeAgentView).toHaveBeenCalledWith('first')
    expect(manager.navigate).toHaveBeenCalledExactlyOnceWith('second', url)
    expect(service.cancelDraft).toHaveBeenCalledWith(
      'project',
      'blank',
      'empty',
      expect.any(Function),
    )
  })
  it('替换空白页期间停止任务，不重建任务或请求网站', async () => {
    const { manager, tasks, tools } = setup(draft)
    await tools.execute('browser_new_tab', {}, context)
    manager.closeAgentView.mockImplementationOnce(async () => {
      tasks.cancelTaskForConversation('chat')
    })
    await expect(tools.execute('browser_navigate', { url }, context)).rejects.toThrow()
    expect(tasks.getActiveTaskForConversation('chat')).toBeNull()
    expect(manager.navigate).not.toHaveBeenCalled()
  })
  it('未保存登录同样共享，原环境由主进程指定', async () => {
    const { manager, tools } = setup(draft)
    await tools.execute('browser_new_tab', { url }, context)
    expect(manager.openWorkspaceTab).toHaveBeenCalledWith(
      workspaceKey,
      'about:blank',
      undefined,
      { profileId: 'profile', draftId: 'D' },
      false,
    )
    expect(manager.navigate).toHaveBeenCalledExactlyOnceWith('first', url)
  })
  it('多账号无默认时使用用户的选择', async () => {
    const { tools, manager, service } = setup(choice)
    await tools.execute('browser_new_tab', { url, accountId: 'B' }, context)
    expect(manager.chooseAgentSiteAccount).toHaveBeenCalledOnce()
    expect(service.resolveSiteLogin).toHaveBeenLastCalledWith('project', {
      origin,
      selectedAccountId: 'A',
      blankDraftId: undefined,
    })
    expect(manager.getViewAccountId('first')).toBe('A')
  })
  it.each(['cancel', 'switch', 'lease', 'archive'])('%s 时不打开也不请求网站', async (mode) => {
    const { tools, manager, service, tasks } = setup(
      mode === 'cancel' || mode === 'switch' ? choice : saved,
    )
    if (mode === 'cancel') manager.chooseAgentSiteAccount.mockResolvedValue(undefined)
    if (mode === 'switch')
      manager.chooseAgentSiteAccount.mockImplementation(async () => {
        manager.getHostWorkspaceKey.mockReturnValue('/other')
        return 'A'
      })
    if (mode === 'archive')
      service.resolveLaunch.mockReturnValue({
        success: false,
        data: { browserProfileId: '', entryUrl: '' },
      })
    if (mode === 'lease')
      tasks.startTask({
        tabId: 'busy',
        goal: '读取',
        correlation: {
          workspaceKey,
          accountId: 'A',
          profileId: 'profile',
          conversationId: 'other',
          agentRunId: 'other',
          agentSessionRef: null,
        },
      })
    await expect(tools.execute('browser_new_tab', { url }, context)).rejects.toThrow()
    expect(manager.openWorkspaceTab).not.toHaveBeenCalled()
    expect(manager.navigate).not.toHaveBeenCalled()
  })
  it('不允许远程、自动、受限任务和错配的项目自动使用本地默认账号', () => {
    for (const extra of [
      { trustedWorkspace: { kind: 'remote', workspaceKey } },
      { workspaceKey: '/other' },
      { ownerExecutionId: 'bot' },
      { scheduledTaskPolicy: {} },
      { articlePublishingPolicy: {} },
      { imageResearchPolicy: {} },
      { workTaskPolicy: {} },
    ])
      expect(interactiveBrowserWorkspace({ ...context, ...extra } as never)).toBeUndefined()
  })
})
