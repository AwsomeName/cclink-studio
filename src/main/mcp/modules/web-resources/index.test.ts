import { describe, expect, it, vi } from 'vitest'
import { accountNavigationOrigins, WebResourceToolModule } from '.'

describe('WebResourceToolModule', () => {
  it('keeps the exact main-bound publishing BrowserTask when the Agent opens the same account again', async () => {
    const cancelTaskForConversation = vi.fn()
    const requestLaunch = vi.fn()
    const existing = {
      id: 'existing-task',
      tabId: 'existing-tab',
      correlation: {
        conversationId: 'conversation',
        agentRunId: 'run',
        accountId: 'selected-account',
        affairId: '11111111-1111-4111-8111-111111111111',
        affairAttemptId: '22222222-2222-4222-8222-222222222222',
      },
    }
    const module = new WebResourceToolModule(
      {
        resolveLaunch: () => ({
          success: true,
          data: {
            entryUrl: 'https://passport.bilibili.com/register',
            browserProfileId: 'original-profile',
          },
        }),
        getSnapshot: () => ({
          success: true,
          data: {
            accounts: [
              { id: 'selected-account', websiteId: 'site', principalId: 'person', label: 'B站' },
            ],
            websites: [{ id: 'site', name: 'B站' }],
            principals: [{ id: 'person', name: '作者' }],
          },
        }),
      } as never,
      {
        launchCoordinator: { requestLaunch } as never,
        browserManager: {} as never,
        browserTaskRuntime: {
          getActiveTaskForConversation: vi.fn(() => existing),
          cancelTaskForConversation,
        } as never,
      },
    )

    await expect(
      module.execute(
        'web_account_open',
        {
          accountId: 'selected-account',
          affairId: '11111111-1111-4111-8111-111111111111',
          attemptId: '22222222-2222-4222-8222-222222222222',
        },
        {
          conversationId: 'conversation',
          agentRunId: 'run',
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace',
            workspaceKey: '/workspace',
          },
        },
      ),
    ).resolves.toMatchObject({
      success: true,
      data: { tabId: 'existing-tab', browserTaskId: 'existing-task' },
    })
    expect(cancelTaskForConversation).not.toHaveBeenCalled()
    expect(requestLaunch).not.toHaveBeenCalled()
  })

  it('binds B站 navigation scope to the selected account and its exact visible Profile', async () => {
    const startTask = vi.fn().mockReturnValue({ id: 'task', tabId: 'visible-tab' })
    const profile = vi.fn().mockReturnValue('original-profile')
    const navigate = vi.fn()
    const openWorkspaceTab = vi.fn().mockResolvedValue('visible-tab')
    const module = new WebResourceToolModule(
      {
        resolveLaunch: () => ({
          success: true,
          data: {
            entryUrl: 'https://passport.bilibili.com/register',
            browserProfileId: 'original-profile',
          },
        }),
        getSnapshot: () => ({
          success: true,
          data: {
            accounts: [
              { id: 'selected-account', websiteId: 'site', principalId: 'person', label: 'B站' },
            ],
            websites: [{ id: 'site', name: 'B站' }],
            principals: [],
          },
        }),
      } as never,
      {
        launchCoordinator: {
          requestLaunch: vi.fn().mockResolvedValue({ tabId: 'visible-tab' }),
        } as never,
        browserManager: {
          openWorkspaceTab,
          getViewWorkspaceKey: () => '/workspace',
          getCurrentURL: () => 'about:blank',
          getViewAccountId: () => 'selected-account',
          getViewProfileId: profile,
          bindProjectTask: vi.fn(),
          navigate,
          closeAgentView: vi.fn().mockResolvedValue(undefined),
        } as never,
        browserTaskRuntime: {
          getActiveTaskForConversation: vi.fn(() => null),
          cancelTaskForConversation: vi.fn(),
          startTask,
          assertAccountAvailable: vi.fn(),
          getActiveTaskForTab: vi.fn(),
        } as never,
      },
    )
    const context = {
      conversationId: 'conversation',
      agentRunId: 'run',
      workspaceKey: '/workspace',
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath: '/workspace',
        workspaceKey: '/workspace',
      },
    }
    await module.execute('web_account_open', { accountId: 'selected-account' }, context)
    expect(startTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: 'visible-tab',
        correlation: expect.objectContaining({
          accountId: 'selected-account',
          profileId: 'original-profile',
          conversationId: 'conversation',
          agentRunId: 'run',
          allowedSiteKey: 'https://bilibili.com',
          allowedOrigins: [
            'https://passport.bilibili.com',
            'https://t.bilibili.com',
            'https://space.bilibili.com',
          ],
        }),
      }),
    )
    startTask.mockClear()
    expect(openWorkspaceTab).toHaveBeenCalledWith('/workspace', 'about:blank', undefined, {
      profileId: 'original-profile',
      accountId: 'selected-account',
    })
    expect(navigate).toHaveBeenCalledOnce()
    profile.mockReturnValue('wrong')
    await expect(
      module.execute('web_account_open', { accountId: 'selected-account' }, context),
    ).rejects.toThrow('隔离登录环境')
    expect(startTask).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledOnce()
  })
  it('allows only the observed B站 login, dynamic and profile origins', () => {
    const origins = accountNavigationOrigins('https://passport.bilibili.com')
    expect(origins).toEqual([
      'https://passport.bilibili.com',
      'https://t.bilibili.com',
      'https://space.bilibili.com',
    ])
    for (const origin of [
      'https://bilibili.com.attacker.test',
      'https://account.bilibili.com',
      'https://member.bilibili.com',
      'http://passport.bilibili.com',
      'https://t.bilibili.com:8443',
      'https://developer.apple.com',
    ])
      expect(accountNavigationOrigins(origin)).toEqual([origin])
  })
  it('allows the observed Xiaohongshu profile and creator origins without wildcard access', () => {
    const origins = ['https://www.xiaohongshu.com', 'https://creator.xiaohongshu.com']
    for (const origin of origins) expect(accountNavigationOrigins(origin)).toEqual(origins)
    for (const origin of [
      'https://www.xiaohongshu.com.attacker.test',
      'https://edith.xiaohongshu.com',
      'https://other.xiaohongshu.com',
      'http://creator.xiaohongshu.com',
      'https://creator.xiaohongshu.com:8443',
    ])
      expect(accountNavigationOrigins(origin)).toEqual([origin])
  })
  it('allows Zhihu profile and article editing origins without broadening account access', () => {
    const origins = ['https://www.zhihu.com', 'https://zhuanlan.zhihu.com']
    for (const origin of origins) expect(accountNavigationOrigins(origin)).toEqual(origins)
    for (const origin of [
      'https://zhuanlan.zhihu.com.attacker.test',
      'https://account.zhihu.com',
      'https://pic.zhihu.com',
      'http://zhuanlan.zhihu.com',
      'https://zhuanlan.zhihu.com:8443',
    ])
      expect(accountNavigationOrigins(origin)).toEqual([origin])
  })
  it('lists safe global account metadata without exposing session or profile data', async () => {
    const getSnapshot = vi.fn(() => ({
      success: true as const,
      data: {
        schemaVersion: 3 as const,
        revision: 7,
        websites: [
          {
            id: 'website-1',
            name: 'Apple Developer',
            origin: 'https://developer.apple.com',
            entryUrl: 'https://developer.apple.com/account/private-path',
            notes: 'private website note',
            createdAt: '2026-08-18T00:00:00.000Z',
            updatedAt: '2026-08-18T00:00:00.000Z',
          },
        ],
        principals: [
          {
            id: 'principal-1',
            kind: 'company' as const,
            name: '张三公司',
            createdAt: '2026-08-18T00:00:00.000Z',
            updatedAt: '2026-08-18T00:00:00.000Z',
          },
        ],
        accounts: [
          {
            id: 'account-1',
            websiteId: 'website-1',
            principalId: 'principal-1',
            label: '发行账号',
            role: '管理员',
            browserProfileId: 'secret-profile-id',
            loginHint: 'private-login-hint',
            loginConfirmedAt: '2026-08-18T01:00:00.000Z',
            createdAt: '2026-08-18T00:00:00.000Z',
            updatedAt: '2026-08-18T00:00:00.000Z',
          },
        ],
        accountGroups: [
          {
            id: 'group-1',
            name: '国内发布矩阵',
            revision: 2,
            accountIds: ['account-1'],
            createdAt: '2026-08-18T00:00:00.000Z',
            updatedAt: '2026-08-18T00:00:00.000Z',
          },
        ],
      },
    }))
    const module = new WebResourceToolModule({ getSnapshot } as never)

    const result = await module.execute('web_accounts_list', {})

    expect(result).toMatchObject({
      success: true,
      data: {
        revision: 7,
        accountCount: 1,
        accounts: [
          {
            accountId: 'account-1',
            accountName: '发行账号',
            websiteName: 'Apple Developer',
            websiteOrigin: 'https://developer.apple.com',
            principalName: '张三公司',
            principalKind: 'company',
            role: '管理员',
            loginStatus: 'user-confirmed',
            archived: false,
          },
        ],
        accountGroups: [
          {
            groupId: 'group-1',
            name: '国内发布矩阵',
            revision: 2,
            members: [{ accountId: 'account-1', accountName: '发行账号' }],
          },
        ],
      },
    })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('secret-profile-id')
    expect(serialized).not.toContain('private-login-hint')
    expect(serialized).not.toContain('private website note')
    expect(serialized).not.toContain('/account/private-path')
  })

  it('keeps archived accounts hidden unless explicitly requested', async () => {
    const getSnapshot = vi.fn(() => ({
      success: true as const,
      data: {
        schemaVersion: 3 as const,
        revision: 1,
        websites: [],
        principals: [],
        accounts: [
          {
            id: 'archived-account',
            websiteId: 'missing',
            principalId: 'missing',
            label: '旧账号',
            browserProfileId: 'profile',
            archivedAt: '2026-08-18T02:00:00.000Z',
            createdAt: '2026-08-18T00:00:00.000Z',
            updatedAt: '2026-08-18T02:00:00.000Z',
          },
        ],
        accountGroups: [],
      },
    }))
    const module = new WebResourceToolModule({ getSnapshot } as never)

    await expect(module.execute('web_accounts_list', {})).resolves.toMatchObject({
      success: true,
      data: { accountCount: 0, accounts: [] },
    })
    await expect(
      module.execute('web_accounts_list', { includeArchived: true }),
    ).resolves.toMatchObject({
      success: true,
      data: { accountCount: 1, accounts: [{ accountName: '旧账号', archived: true }] },
    })
  })

  it.each([false, true])(
    'opens one explicit account through the trusted visible-tab bridge without exposing profile data (worktree %s)',
    async (tree) => {
      const accountId = '4fa85f64-5717-4562-b3fc-2c963f66afa6'
      const affairId = '11111111-1111-4111-8111-111111111111'
      const attemptId = '22222222-2222-4222-8222-222222222222'
      const resolveLaunch = vi.fn(() => ({
        success: true as const,
        data: {
          webResourceRef: { accountId },
          title: 'Apple Developer',
          entryUrl: 'https://developer.apple.com/account/private',
          browserProfileId: 'secret-profile-id',
        },
      }))
      const getSnapshot = vi.fn(() => ({
        success: true as const,
        data: {
          schemaVersion: 3 as const,
          revision: 1,
          websites: [
            {
              id: 'website-1',
              name: 'Apple Developer',
              origin: 'https://developer.apple.com',
              entryUrl: 'https://developer.apple.com/account/private',
            },
          ],
          principals: [{ id: 'principal-1', kind: 'company', name: '张三公司' }],
          accounts: [
            {
              id: accountId,
              websiteId: 'website-1',
              principalId: 'principal-1',
              label: '发行账号',
              browserProfileId: 'secret-profile-id',
              loginConfirmedAt: '2026-08-18T01:00:00.000Z',
            },
          ],
          accountGroups: [],
        },
      }))
      const requestLaunch = vi.fn().mockResolvedValue({ tabId: 'account-tab' })
      const waitForViewBinding = vi.fn().mockResolvedValue(true)
      const startTask = vi.fn().mockReturnValue({ id: 'browser-task' })
      const updateCorrelation = vi.fn()
      const resolveAllowedOrigins = vi
        .fn()
        .mockResolvedValue(['https://mp.csdn.net', 'https://app-blog.csdn.net'])
      const module = new WebResourceToolModule({ resolveLaunch, getSnapshot } as never, {
        launchCoordinator: { requestLaunch } as never,
        browserManager: { waitForViewBinding } as never,
        browserTaskRuntime: {
          getActiveTaskForConversation: vi.fn(() => null),
          cancelTaskForConversation: vi.fn(),
          startTask,
          updateCorrelation,
        } as never,
        webAffairService: {
          bindAttempt: vi.fn().mockResolvedValue({
            success: true,
            data: { flow: { nodes: [{ id: 'node-a' }] } },
          }),
        } as never,
        resolveWorkspaceId: async (path) => (path === '/workspace/a' ? 'workspace-a-id' : null),
        articlePublishingBrowserPolicy: { resolveAllowedOrigins } as never,
      })

      const result = await module.execute(
        'web_account_open',
        { accountId, affairId, attemptId },
        {
          conversationId: 'conversation-a',
          agentRunId: 'run-a',
          agentGoal: '  检查\n 审核 ' + '中'.repeat(220),
          trustedWorkspace: {
            kind: 'local',
            rootPath: tree ? '/checkout' : '/workspace/a',
            ...(tree ? { execution: 'session-worktree' as const } : {}),
            workspaceKey: '/workspace/a',
          },
        },
      )

      expect(requestLaunch).toHaveBeenCalledWith(
        { kind: 'local', path: '/workspace/a' },
        expect.objectContaining({ browserProfileId: 'secret-profile-id' }),
      )
      expect(waitForViewBinding).toHaveBeenCalledWith(
        'account-tab',
        '/workspace/a',
        'secret-profile-id',
        accountId,
        'https://developer.apple.com/account/private',
        undefined,
      )
      expect(startTask).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: 'account-tab',
          goal: '检查 审核 ' + '中'.repeat(194),
          correlation: expect.objectContaining({ accountId, profileId: 'secret-profile-id' }),
        }),
      )
      expect(resolveAllowedOrigins).toHaveBeenCalledWith({
        workspacePath: '/workspace/a',
        affairId,
        attemptId,
        accountId,
      })
      expect(startTask).toHaveBeenCalledWith(
        expect.objectContaining({
          correlation: expect.objectContaining({
            affairId,
            affairAttemptId: attemptId,
            allowedOrigins: ['https://mp.csdn.net', 'https://app-blog.csdn.net'],
          }),
        }),
      )
      expect(JSON.stringify(result)).not.toContain('secret-profile-id')
      expect(result).toMatchObject({
        success: true,
        data: { accountId, tabId: 'account-tab', browserTaskId: 'browser-task' },
      })
    },
  )
})
