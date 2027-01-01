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
  const urls = new Map<string, string>()
  let current = 'about:blank'
  const profiles = new Map<string, { profileId: string; accountId?: string; draftId?: string }>()
  const listeners = new Set<(key: string | null) => void>()
  const manager = {
    reportAccountWait: vi.fn(),
    hasProfileView: vi.fn(() => false),
    getHostWorkspaceKey: vi.fn(() => workspaceKey),
    onMainWorkspaceChanged(callback: (key: string | null) => void) {
      listeners.add(callback)
      callback(manager.getHostWorkspaceKey())
      return () => listeners.delete(callback)
    },
    activate(key: string) {
      manager.getHostWorkspaceKey.mockReturnValue(key)
      for (const listener of listeners) listener(key)
    },
    getViewWorkspaceKey: () => workspaceKey,
    isAgentCreatedTab: (id: string) => profiles.has(id),
    getViewAccountId: (id: string) => profiles.get(id)?.accountId ?? null,
    getViewProfileId: (id: string) => profiles.get(id)?.profileId,
    getAgentBlankDraftId: (id: string) =>
      id === 'first' && current === 'about:blank' ? profiles.get(id)?.draftId : undefined,
    getDraftAdoptionProfileId: (id: string) => profiles.get(id)?.profileId,
    getCurrentURL: (id: string) => urls.get(id),
    getTitle: () => '用户中心',
    chooseAgentSiteAccount: vi.fn(async (): Promise<string | undefined> => 'A'),
    openWorkspaceTab: vi.fn(
      async (_key: string, initial: string, _signal: unknown, ref: { profileId: string }) => {
        const id = profiles.size ? 'second' : 'first'
        profiles.set(id, ref)
        urls.set(id, initial)
        current = initial
        return id
      },
    ),
    navigate: vi.fn(async (id: string, destination: string) => {
      expect(tasks.getActiveTaskForTab(id)?.correlation?.accountId).toBe(
        profiles.get(id)?.accountId,
      )
      urls.set(id, destination)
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
    async (path) => (path === workspaceKey ? 'project' : null),
  )
  return { tasks, manager, service, tools, page, listeners }
}
describe('未挂载时按项目站点解析 Agent 登录', () => {
  it.each(['browser_new_tab', 'browser_navigate'])(
    '%s 在另一项目中按发起项目登录开页，不切回项目',
    async (name) => {
      const { tools, tasks, manager, service, listeners } = setup(draft)
      const params = name === 'browser_new_tab' ? {} : { url }
      manager.activate('/other')
      await tools.execute(name, params, context)
      expect(manager.getHostWorkspaceKey()).toBe('/other')
      expect(manager.openWorkspaceTab.mock.calls[0][0]).toBe(workspaceKey)
      expect(
        name === 'browser_new_tab' ? service.beginDraft : service.resolveSiteLogin,
      ).toHaveBeenCalledOnce()
      expect(tasks.getActiveTaskForConversation('chat')?.correlation).toMatchObject({
        workspaceKey,
        agentRunId: 'run',
      })
      expect(listeners.size).toBe(0)
    },
  )
  it.each([true, false])('开页失败时只回收无页面占用的新空白草稿，已占用=%s', async (retained) => {
    const { tools, manager, service } = setup(draft)
    manager.hasProfileView.mockReturnValue(retained)
    manager.openWorkspaceTab.mockRejectedValueOnce(Error('未接纳'))
    await expect(tools.execute('browser_new_tab', {}, context)).rejects.toThrow('未接纳')
    expect(service.cancelDraft).toHaveBeenCalledTimes(retained ? 0 : 1)
  })
  it('创建空白草稿期间切走又切回，仍绑定原项目', async () => {
    const { tools, manager, service, listeners } = setup(draft)
    service.beginDraft.mockImplementationOnce(async () => {
      manager.activate('/other')
      manager.activate(workspaceKey)
      return { success: true, data: { draftId: 'blank', browserProfileId: 'empty' } }
    })
    await tools.execute('browser_new_tab', {}, context)
    expect(manager.openWorkspaceTab).toHaveBeenCalledOnce()
    expect(service.cancelDraft).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })
  it.each([true, false])('后台无默认账号时等切回，取消=%s', async (cancel) => {
    const { tools, manager, listeners } = setup(choice)
    manager.activate('/other')
    const abort = new AbortController()
    const run = tools.execute(
      'browser_navigate',
      { url },
      { ...context, abortSignal: abort.signal },
    )
    await vi.waitFor(() => expect(listeners.size).toBe(1))
    expect(manager.chooseAgentSiteAccount).not.toHaveBeenCalled()
    expect(manager.navigate).not.toHaveBeenCalled()
    expect(manager.reportAccountWait).toHaveBeenCalledWith({
      workspaceKey,
      conversationId: 'chat',
      agentRunId: 'run',
      waiting: true,
    })
    if (cancel) {
      abort.abort()
      await expect(run).rejects.toThrow()
      expect(manager.openWorkspaceTab).not.toHaveBeenCalled()
    } else {
      manager.activate(workspaceKey)
      await run
      expect(manager.navigate).toHaveBeenCalledOnce()
    }
    expect(manager.reportAccountWait).toHaveBeenLastCalledWith({
      workspaceKey,
      conversationId: 'chat',
      agentRunId: 'run',
      waiting: false,
    })
    expect(listeners.size).toBe(0)
  })
  it('选择账号期间切走又切回，不沿用旧选择或请求网站', async () => {
    const { tools, manager, service, listeners } = setup(choice)
    manager.chooseAgentSiteAccount.mockImplementationOnce(async () => {
      manager.activate('/other')
      manager.activate(workspaceKey)
      return 'A'
    })
    await expect(tools.execute('browser_navigate', { url }, context)).rejects.toThrow(
      '期间已切换项目',
    )
    expect(service.resolveSiteLogin).toHaveBeenCalledOnce()
    expect(manager.openWorkspaceTab).not.toHaveBeenCalled()
    expect(manager.navigate).not.toHaveBeenCalled()
    expect(service.cancelDraft).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })
  it.each(['browser_navigate', 'browser_new_tab'])(
    '%s 从登记账号打开官网，再跳转到同站用户中心',
    async (name) => {
      const { tools, manager, service, tasks } = setup(saved)
      service.resolveLaunch.mockReturnValue({
        success: true,
        data: { browserProfileId: 'profile', entryUrl: 'https://register.ccopyright.com.cn/' },
      })
      const home = 'https://www.ccopyright.com.cn/'
      await tools.execute(name, { url: home }, context)
      expect(manager.navigate).toHaveBeenCalledExactlyOnceWith(
        'first',
        home,
        expect.objectContaining({ timeoutMs: 30_000 }),
      )
      const next = 'https://user.ccopyright.com.cn/list'
      await tools.execute('browser_navigate', { url: next }, context)
      expect(manager.navigate).toHaveBeenLastCalledWith(
        'first',
        next,
        expect.objectContaining({ timeoutMs: 30_000 }),
      )
      expect(manager.openWorkspaceTab).toHaveBeenCalledOnce()
      expect(tasks.getActiveTaskForConversation('chat')?.correlation).toMatchObject({
        accountId: 'A',
        allowedSiteKey: 'https://ccopyright.com.cn',
      })
    },
  )

  it.each(['browser_navigate', 'browser_new_tab'])(
    '%s 从账号页打开无关普通网站，独立解析并保留原页',
    async (name) => {
      const { tools, manager, service, tasks } = setup(saved)
      await tools.execute('browser_navigate', { url }, context)
      const first = tasks.getActiveTaskForConversation('chat')!
      service.resolveSiteLogin.mockResolvedValueOnce({
        success: true,
        data: { kind: 'draft', draftId: 'public', browserProfileId: 'separate' },
      })
      const other = 'https://www.example.com.evil.net/news'
      await tools.execute(name, { url: other }, context)
      expect(manager.getCurrentURL('first')).toBe(url)
      expect(manager.navigate).toHaveBeenLastCalledWith(
        'second',
        other,
        expect.objectContaining({ timeoutMs: 30_000 }),
      )
      expect(manager.getViewAccountId('second')).toBeNull()
      expect(manager.getViewProfileId('second')).toBe('separate')
      expect(tasks.getTask(first.id)?.status).toBe('completed')
      tasks.assertAccountAvailable('A')
    },
  )

  it('跨站选择取消保留原任务与账号租约', async () => {
    const { tools, manager, service, tasks } = setup(saved)
    await tools.execute('browser_navigate', { url }, context)
    const first = tasks.getActiveTaskForConversation('chat')!
    service.resolveSiteLogin.mockResolvedValueOnce({ success: true, data: choice })
    manager.chooseAgentSiteAccount.mockResolvedValueOnce(undefined)
    await expect(
      tools.execute('browser_new_tab', { url: 'https://other.net/' }, context),
    ).rejects.toThrow('取消')
    expect(tasks.getActiveTaskForConversation('chat')?.id).toBe(first.id)
    expect(() => tasks.assertAccountAvailable('A')).toThrow('另一个 Agent')
    expect(manager.openWorkspaceTab).toHaveBeenCalledOnce()
  })

  it('账号服务返回不同站点时不在错误的登录环境发出请求', async () => {
    const { tools, manager } = setup(saved)
    await expect(
      tools.execute('browser_navigate', { url: 'https://example.com.other.net/' }, context),
    ).rejects.toThrow('账号边界')
    expect(manager.openWorkspaceTab).not.toHaveBeenCalled()
  })

  it('首个页面提交晚于 Electron 时等待原绑定页面，不重复导航', async () => {
    const { tools, manager, page } = setup(draft)
    page.url.mockReturnValueOnce('about:blank')
    await tools.execute('browser_new_tab', { url }, context)
    expect(page.waitForURL).toHaveBeenCalledOnce()
    expect(manager.navigate).toHaveBeenCalledExactlyOnceWith(
      'first',
      url,
      expect.objectContaining({ timeoutMs: 30_000 }),
    )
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
      expect(manager.navigate).toHaveBeenCalledExactlyOnceWith(
        'first',
        url,
        expect.objectContaining({ timeoutMs: 30_000 }),
      )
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
    expect(manager.navigate).toHaveBeenCalledExactlyOnceWith(
      'second',
      url,
      expect.objectContaining({ timeoutMs: 30_000 }),
    )
    expect(service.cancelDraft).toHaveBeenCalledWith(
      'project',
      'blank',
      'empty',
      expect.any(Function),
    )
  })
  it('空白页后另开有网址的新标签，按目标站点绑定且不回收前一页', async () => {
    const { tools, service, manager } = setup(saved)
    await tools.execute('browser_new_tab', {}, context)
    await tools.execute('browser_new_tab', { url }, context)
    expect(service.resolveSiteLogin).toHaveBeenCalledWith('project', {
      origin,
      blankDraftId: undefined,
    })
    expect(manager.getViewAccountId('second')).toBe('A')
    expect(manager.getCurrentURL('first')).toBe('about:blank')
    expect(manager.closeAgentView).not.toHaveBeenCalled()
    expect(service.cancelDraft).not.toHaveBeenCalled()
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
    expect(manager.navigate).toHaveBeenCalledExactlyOnceWith(
      'first',
      url,
      expect.objectContaining({ timeoutMs: 30_000 }),
    )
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
  it('独立目录沿用原项目账号，未签发的双路径仍拒绝', async () => {
    const { tools, service, manager } = setup(saved)
    const trustedWorkspace = { ...context.trustedWorkspace, rootPath: '/checkout' }
    expect(interactiveBrowserWorkspace({ ...context, trustedWorkspace })).toBeUndefined()
    await tools.execute(
      'browser_navigate',
      { url },
      { ...context, trustedWorkspace: { ...trustedWorkspace, execution: 'session-worktree' } },
    )
    expect(service.resolveSiteLogin.mock.calls[0][0]).toBe('project')
    expect(manager.openWorkspaceTab.mock.calls[0][0]).toBe(workspaceKey)
  })
  it('不允许远程、自动、受限任务和错配的项目自动使用本地默认账号', () => {
    for (const extra of [
      { trustedWorkspace: { kind: 'remote', workspaceKey } },
      { workspaceKey: '/other' },
      { ownerExecutionId: 'bot' },
      { scheduledTaskPolicy: {} },
      { articlePublishingPolicy: {} },
      { imageResearchPolicy: {} },
      { affairDiscussion: {} },
    ])
      expect(interactiveBrowserWorkspace({ ...context, ...extra } as never)).toBeUndefined()
  })
})
