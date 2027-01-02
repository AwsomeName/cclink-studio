import { BrowserTaskRuntime } from '../../../browser/browser-task-runtime'
import { describe, it, expect, vi } from 'vitest'
import { toolNameToActionType, BrowserToolModule } from './index'
import { PLAYWRIGHT_ACTION_TYPES } from '../../../playwright/playwright-actions'

function createBrowserRuntime() {
  return new BrowserTaskRuntime({
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  } as never)
}

it.each([
  ['click', 'Design', '', false],
  ['click', 'Payload', '', false],
  ['click', '提交记录', '', false],
  ['click', '搜索', 'submit', false],
  ['pressKey', '查询词', 'search', false],
  ['click', 'Sign contract', '', true],
  ['click', 'Pay now', '', true],
  ['click', '提交申请', '', true],
  ['click', '发布', 'submit', true],
  ['pressKey', '', 'text', true],
] as const)(
  'checks the actual browser guard on %s %s %s',
  async (action, label, type, sensitive) => {
    const element = {
      closest: () => null,
      textContent: label,
      getAttribute: (key: string) => (key === 'type' ? type : null),
    }
    const page = {
      url: () => 'https://example.test/',
      locator: () => ({
        count: async () => 1,
        evaluate: async (fn: (el: unknown, a: string) => unknown, a: string) => fn(element, a),
      }),
    }
    const module = new BrowserToolModule({} as never)
    const reason = await module['getGenericSensitiveActionReason'](
      action,
      { selector: 'button', key: 'Enter' },
      page as never,
    )
    expect(!!reason).toBe(sensitive)
  },
)

it.each([
  ['click', '查看提交记录', { href: '/submissions' }, false],
  ['click', '展开更多', {}, false],
  ['click', '支付方式', {}, false],
  ['click', '发布历史', { href: '/publish/history' }, false],
  ['click', '支付方式', { type: 'button', method: 'post' }, false],
  ['click', '查看删除记录', { href: '/trash' }, false],
  ['click', '搜索文章', { type: 'submit', method: 'get' }, false],
  ['click', 'Search articles', { type: 'submit', method: 'get' }, false],
  ['click', '查看提交记录', { href: '/submit' }, true],
  ['click', '支付方式', { href: '/pay/42' }, true],
  ['click', '搜索文章', { href: '/delete' }, true],
  ['click', '写文章', { href: '/publish' }, false],
  ['click', '预览', { type: 'button', action: '/publish' }, false],
  ['click', '标题', { type: 'text', action: '/publish' }, false],
  ['click', '支付方式', { external: true, method: 'post' }, true],
  ['click', '支付方式', { type: 'image', method: 'post' }, true],
  ['click', '搜索文章', { type: 'submit', external: true, method: 'post' }, true],
  ['click', '提交记录', { method: 'post' }, true],
  ['click', '支付方式', { type: 'submit', method: 'post' }, true],
  ['click', '搜索文章', { type: 'submit', method: 'post' }, true],
  ['click', '搜索并发布', { type: 'submit', method: 'get' }, true],
  ['click', '查询并转账', { type: 'submit', method: 'get' }, true],
  ['pressKey', '搜索文章', { type: 'text', method: 'get' }, true],
  ['click', '删除记录', { type: 'button' }, true],
  ['click', '确认支付方式', { type: 'button' }, true],
  ['click', '授权登录', { href: '/oauth' }, true],
  ['click', '确认发布', { type: 'button' }, true],
] as [
  string,
  string,
  { href?: string; type?: string; method?: string; action?: string; external?: boolean },
  boolean,
][])(
  'uses navigation and form semantics on %s %s %j',
  async (action, label, attributes, sensitive) => {
    const form =
      attributes.method || attributes.action
        ? {
            getAttribute: (key: string) =>
              key === 'method' ? attributes.method : key === 'action' ? attributes.action : null,
          }
        : null
    const element = {
      tagName: 'BUTTON',
      form: attributes.external ? form : undefined,
      type: attributes.type || 'submit',
      closest: (selector: string): unknown => {
        if (selector === 'form' && !attributes.external) return form
        return null
      },
      textContent: label,
      getAttribute: (key: string) =>
        key === 'type' ? attributes.type : key === 'href' ? attributes.href : null,
    }
    const page = {
      url: () => 'https://example.test/',
      locator: () => ({
        count: async () => 1,
        evaluate: async (fn: (el: unknown, a: string) => unknown, a: string) => fn(element, a),
      }),
    }
    const module = new BrowserToolModule({} as never)
    const reason = await module['getGenericSensitiveActionReason'](
      action,
      { selector: 'button', key: 'Enter' },
      page as never,
    )
    expect(!!reason).toBe(sensitive)
  },
)

describe('Agent 主动关页', () => {
  function setup(close: (runtime: BrowserTaskRuntime, id: string) => void) {
    const runtime = createBrowserRuntime()
    const context = { conversationId: 'conversation', agentRunId: 'run', workspaceKey: '/project' }
    const task = runtime.startTask({
      goal: '读取网页',
      tabId: 'bound',
      correlation: { ...context, agentSessionRef: null, profileId: null },
    })
    const page = { url: () => 'https://example.test', close: async () => close(runtime, task.id) }
    const tools = new BrowserToolModule(
      { switchToPage: vi.fn(), getPageById: () => page, unregisterPage: vi.fn() } as never,
      runtime,
      {
        isAgentCreatedTab: (id: string) => id === 'bound',
        getCurrentURL: page.url,
        getViewWorkspaceKey: () => context.workspaceKey,
        getViewProfileId: () => null,
      } as never,
    )
    return {
      runtime,
      task,
      run: (tabId = 'bound') => tools.execute('browser_close_tab', { tabId }, context),
    }
  }

  it.each(['before', 'after'])('handles destruction %s close resolves', async (order) => {
    const { runtime, task, run } = setup((owner, id) => {
      if (order === 'before') owner.cancelTasksForTab('bound')
      expect(owner.getTask(id)?.status).toBe('running')
    })
    await run()
    if (order === 'after') runtime.cancelTasksForTab('bound')
    expect(runtime.getTask(task.id)?.status).toBe('completed')
    expect(runtime.listActionLogs(task.id)).toMatchObject([
      { action: 'closeTab', status: 'succeeded' },
    ])
  })

  it('does not hide destruction if close fails', async () => {
    const { runtime, task, run } = setup((owner) => {
      owner.cancelTasksForTab('bound')
      throw new Error('close failed')
    })
    await expect(run()).rejects.toThrow('close failed')
    expect(runtime.getTask(task.id)).toMatchObject({
      status: 'cancelled',
      failureReason: 'tab_closed',
    })
  })

  it('does not override explicit cancellation during close', async () => {
    const { runtime, task, run } = setup((owner, id) => owner.cancelTask(id))
    await run()
    expect(runtime.getTask(task.id)).toMatchObject({
      status: 'cancelled',
      failureReason: 'user_interrupted',
    })
  })

  it.each([false, true])(
    'keeps a failed read unless a retry succeeded (retry=%s)',
    async (retry) => {
      const { runtime, task, run } = setup((owner) => owner.cancelTasksForTab('bound'))
      const read = () =>
        runtime.startActionLog({
          taskRunId: task.id,
          tabId: task.tabId,
          action: 'extract',
          paramsSummary: 'body',
        })
      runtime.failActionLog(read().id, {
        reason: 'selector_missing',
        errorMessage: '没有读取到正文',
      })
      if (retry) runtime.succeedActionLog(read().id)
      await run()
      expect(runtime.getTask(task.id)?.status).toBe(retry ? 'completed' : 'failed')
    },
  )

  it('does not treat closing another tab as completion of the bound task', async () => {
    const { runtime, task, run } = setup((owner) => owner.cancelTasksForTab('other'))
    await expect(run('other')).rejects.toThrow('只允许切换或关闭本轮')
    expect(runtime.getTask(task.id)?.status).toBe('running')
    runtime.cancelTasksForTab('bound')
    expect(runtime.getTask(task.id)?.failureReason).toBe('tab_closed')
  })
})

// ─── toolNameToActionType ────────────────────────────

describe('toolNameToActionType', () => {
  it('简单工具名：去掉 browser_ 前缀', () => {
    expect(toolNameToActionType('browser_navigate')).toBe('navigate')
  })

  it('多段 snake_case 转为 camelCase', () => {
    expect(toolNameToActionType('browser_wait_for_selector')).toBe('waitForSelector')
  })

  it('单段工具名：直接去掉前缀', () => {
    expect(toolNameToActionType('browser_screenshot')).toBe('screenshot')
  })

  it('已经是 camelCase（goBack）保持不变', () => {
    expect(toolNameToActionType('browser_goBack')).toBe('goBack')
  })

  it('没有 browser_ 前缀时不报错', () => {
    expect(toolNameToActionType('navigate')).toBe('navigate')
  })

  it('空字符串返回空字符串', () => {
    expect(toolNameToActionType('')).toBe('')
  })
})

// ─── BrowserToolModule 工具定义校验 ──────────────────

// BrowserToolModule 的 tools 属性暴露了 BROWSER_TOOL_DEFINITIONS
// 需要传入 mock PlaywrightBridge（只读操作不需要真正连接）
const mockBridge = { getPage: () => null } as any
const module = new BrowserToolModule(mockBridge)
const TOOLS = module.tools

describe('BrowserToolModule 工具定义', () => {
  it.each(['browser_new_tab', 'browser_navigate'])(
    '%s 说明新建后台页与指定账号打开的登录差异',
    (name) => {
      const description = TOOLS.find((tool) => tool.name === name)?.description
      expect(description).toContain('项目同站默认登录')
      expect(description).toContain('web_account_open')
      expect(description).toContain('用户明确指定')
    },
  )

  it('应该有 44 个工具定义', () => {
    expect(TOOLS).toHaveLength(44)
  })

  it('所有工具名以 browser_ 开头', () => {
    for (const def of TOOLS) {
      expect(def.name).toMatch(/^browser_/)
    }
  })

  it('工具名没有重复', () => {
    const names = TOOLS.map((d) => d.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('每个工具都有必需字段', () => {
    for (const def of TOOLS) {
      expect(def).toHaveProperty('name')
      expect(def).toHaveProperty('description')
      expect(def).toHaveProperty('inputSchema')
      expect(def).toHaveProperty('annotations')
      expect(def.inputSchema).toHaveProperty('type', 'object')
      expect(def.inputSchema).toHaveProperty('properties')
    }
  })

  it('annotations 的 readOnlyHint 和 destructiveHint 都是布尔值', () => {
    for (const def of TOOLS) {
      expect(typeof def.annotations.readOnlyHint).toBe('boolean')
      expect(typeof def.annotations.destructiveHint).toBe('boolean')
    }
  })

  it('每个工具名都能映射到有效的 action type', () => {
    for (const def of TOOLS) {
      const actionType = toolNameToActionType(def.name)
      expect(PLAYWRIGHT_ACTION_TYPES).toContain(actionType)
    }
  })

  it('does not expose Cookie values or Cookie injection to the general Agent', async () => {
    const names = TOOLS.map((tool) => tool.name)
    expect(names).not.toContain('browser_get_cookies')
    expect(names).not.toContain('browser_set_cookie')
    await expect(module.execute('browser_get_cookies', {})).rejects.toThrow(
      '通用 Agent 不开放 Cookie 读取或写入',
    )
    await expect(
      module.execute('browser_set_cookie', { name: 'sid', value: 'cookie-canary-secret' }),
    ).rejects.toThrow('通用 Agent 不开放 Cookie 读取或写入')
  })
})

describe('BrowserToolModule 可视浏览器同步', () => {
  it('returns only same-origin, non-secret child URLs without switching account tabs', async () => {
    const url = 'https://mp.toutiao.com/profile_v4/manage/draft'
    const child = 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=123'
    const getAccountChildPageUrls = vi.fn(() => [
      child,
      'https://other.example/draft',
      `${child}&token=secret`,
    ])
    const module = new BrowserToolModule({} as any, null, {
      getCurrentURL: () => url,
      getTitle: () => '头条',
      getAccountChildPageUrls,
    } as any)
    const result = await (module as any).executeVisibleBrowserAction(
      'getTabInfo',
      {},
      null,
      'account-source',
      '/workspace/a',
    )
    expect(result).toMatchObject({ url, tabId: 'account-source', openedPageUrls: [child] })
    expect(getAccountChildPageUrls).toHaveBeenCalledExactlyOnceWith('account-source')
  })

  it('exposes the adopted Zhihu write child without accepting arbitrary cross-origin pages', async () => {
    const child = 'https://zhuanlan.zhihu.com/write'
    const module = new BrowserToolModule({} as any, null, {
      getCurrentURL: () => 'https://www.zhihu.com/creator/manage/creation/draft?type=article',
      getTitle: () => '知乎草稿箱',
      getAccountChildPageUrls: () => [
        child,
        'https://zhuanlan.zhihu.com/p/123/edit',
        'https://other.example/write',
        'http://zhuanlan.zhihu.com/write',
        `${child}?token=secret`,
      ],
    } as any)
    const result = await (module as any).executeVisibleBrowserAction(
      'getTabInfo',
      {},
      null,
      'account-source',
      '/workspace/a',
    )
    expect(result).toMatchObject({ tabId: 'account-source', openedPageUrls: [child] })
  })

  it.each([
    ['text=/^草稿箱/', '草稿箱 (1)', 1, false],
    ['text="发布"', '发布', 1, true],
    ['text="草稿箱"', '草稿箱', 2, true],
    ['text="草稿箱"', '草稿箱', 0, true],
  ])(
    'checks the actual Playwright target for %s (count %s)',
    async (selector, label, count, blocked) => {
      const element = { closest: () => null, getAttribute: () => null, textContent: label }
      const evaluate = vi.fn(async (fn, action) => fn(element, action))
      const locator = vi.fn(() => ({ count: async () => count, evaluate }))
      const module = new BrowserToolModule({} as any)
      const result = (module as any).getGenericSensitiveActionReason(
        'click',
        { selector },
        { locator },
      )
      if (count !== 1) {
        await expect(result).rejects.toThrow(`目标匹配 ${count} 个元素，未执行动作`)
        expect(evaluate).not.toHaveBeenCalled()
      } else {
        expect(Boolean(await result)).toBe(blocked)
      }
      expect(locator).toHaveBeenCalledWith(selector)
    },
  )

  it('blocks the closed-shadow Xiaohongshu final click without an article permit', async () => {
    const locator = vi.fn()
    const module = new BrowserToolModule({} as any)
    const reason = await (module as any).getGenericSensitiveActionReason(
      'click',
      { selector: 'xhs-publish-btn[submit-text="发布"]' },
      { locator },
    )
    expect(reason).toContain('文章发布事务的精确授权')
    expect(locator).not.toHaveBeenCalled()
  })

  it('forces one-time confirmation for a V2EX final publish control', async () => {
    const page = {
      url: () => 'https://www.v2ex.com/new/create',
      evaluate: vi.fn().mockResolvedValue({ sensitive: true, label: '创建主题' }),
      click: vi.fn().mockResolvedValue(undefined),
    }
    const bridge = {
      getPage: () => page,
      getActiveTabId: () => 'v2ex-tab',
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserManager = {
      waitForActiveView: vi.fn().mockResolvedValue('v2ex-tab'),
      getActiveViewId: () => 'v2ex-tab',
      setActive: vi.fn(),
      getCurrentURL: () => 'https://www.v2ex.com/new/create',
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(
      module.getExecutionPolicy('browser_click', { selector: '#submit' }),
    ).resolves.toEqual({
      requireConfirmation: true,
      humanOnly: true,
      riskLevel: 'destructive',
      reason: 'V2EX 最终发布动作（创建主题）',
      allowAlways: false,
    })
    await expect(module.execute('browser_click', { selector: '#submit' })).rejects.toThrow(
      '必须先取得本次用户确认',
    )
    await expect(
      module.getExecutionPolicy('browser_evaluate', {
        expression: 'fetch("/t/1", {method:"POST"})',
      }),
    ).resolves.toEqual({
      requireConfirmation: true,
      humanOnly: true,
      riskLevel: 'destructive',
      reason: 'V2EX 发布页面脚本执行（可能绕过可见提交控件）',
      allowAlways: false,
    })
    await expect(
      module.execute('browser_evaluate', { expression: 'document.title' }),
    ).rejects.toThrow('必须先取得本次用户确认')
    await expect(
      module.execute('browser_click', { selector: '#submit' }, { confirmationGranted: true }),
    ).resolves.toEqual({ clicked: '#submit' })
    expect(page.click).toHaveBeenCalledTimes(1)
  })

  it('keeps registered-account tasks from exposing session data or executing final actions', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '办理事务',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://example.com'],
      },
    }
    const page = {
      url: () => 'https://example.com/form',
      evaluate: vi.fn().mockResolvedValue({ sensitive: true, label: '提交申请' }),
      locator: (selector: string) => ({
        count: async () => (selector === '#missing' ? 0 : selector === '.ambiguous' ? 2 : 1),
        evaluate: async () => ({ sensitive: true, label: '提交申请' }),
      }),
      click: vi.fn(),
    }
    const bridge = {
      getPage: () => page,
      getPageById: () => page,
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserTaskRuntime = {
      getActiveTaskForConversation: vi.fn().mockReturnValue(accountTask),
      assertCanRunAction: vi.fn().mockReturnValue(accountTask),
      pauseForTakeover: vi.fn(),
    }
    const browserManager = {
      getViewWorkspaceKey: () => '/workspace/a',
      getViewProfileId: () => 'profile-a',
      isWorkspaceActive: () => true,
      setActive: vi.fn(),
      getCurrentURL: () => 'https://example.com/form',
    }
    const module = new BrowserToolModule(
      bridge as any,
      browserTaskRuntime as any,
      browserManager as any,
    )
    const context = { conversationId: 'conversation-a', workspaceKey: '/workspace/a' }

    await expect(
      module.getExecutionPolicy('browser_click', { selector: '#draft' }, context),
    ).resolves.toEqual({
      requireConfirmation: false,
      authorizationSatisfied: true,
    })
    await expect(module.execute('browser_get_cookies', {}, context)).rejects.toThrow(
      '通用 Agent 不开放 Cookie 读取或写入',
    )
    for (const selector of ['#missing', '.ambiguous']) {
      await expect(module.execute('browser_click', { selector }, context)).rejects.toThrow(
        '未执行动作；请重新读取页面',
      )
      expect(browserTaskRuntime.pauseForTakeover).not.toHaveBeenCalled()
      expect(page.click).not.toHaveBeenCalled()
    }
    await expect(module.execute('browser_click', { selector: '#submit' }, context)).rejects.toThrow(
      '敏感最终动作',
    )
    expect(browserTaskRuntime.pauseForTakeover).toHaveBeenCalledWith(
      'task-a',
      '检测到敏感最终动作（提交申请）',
    )
    expect(page.click).not.toHaveBeenCalled()
  })

  it('uses the article policy for Playwright selectors instead of the generic keyword guard', async () => {
    const selector = 'button:has-text("确认上传")'
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '发布 CSDN 文章',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://mp.csdn.net', 'https://app-blog.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    }
    const page = {
      url: () => 'https://app-blog.csdn.net/csdn/aiChatNew',
      click: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn(),
    }
    const bridge = {
      getPage: () => page,
      getPageById: () => page,
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserTaskRuntime = {
      getActiveTaskForConversation: vi.fn().mockReturnValue(accountTask),
      assertCanRunAction: vi.fn().mockReturnValue(accountTask),
      startActionLog: vi.fn().mockReturnValue({ id: 'action-a' }),
      succeedActionLog: vi.fn(),
    }
    const browserManager = {
      getViewWorkspaceKey: () => '/workspace/a',
      getViewProfileId: () => 'profile-a',
      isWorkspaceActive: () => true,
      setActive: vi.fn(),
      getCurrentURL: () => 'https://app-blog.csdn.net/csdn/aiChatNew',
    }
    const articlePolicy = {
      classifyAction: vi.fn().mockResolvedValue({ kind: 'allow' }),
      recordHandoff: vi.fn(),
    }
    const module = new BrowserToolModule(
      bridge as any,
      browserTaskRuntime as any,
      browserManager as any,
      null,
      articlePolicy as any,
    )
    const context = {
      conversationId: 'conversation-a',
      workspaceKey: '/workspace/a',
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath: '/workspace/a',
        workspaceKey: '/workspace/a',
      },
    }

    await expect(module.execute('browser_click', { selector }, context)).resolves.toEqual({
      clicked: selector,
    })
    expect(page.click).toHaveBeenCalledWith(selector)
    expect(page.evaluate).not.toHaveBeenCalled()
    expect(articlePolicy.classifyAction).toHaveBeenCalled()
  })

  it('consumes an article side-effect capability before calling Playwright', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '发布 CSDN 文章',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://app-blog.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    }
    const page = {
      url: () => 'https://app-blog.csdn.net/csdn/aiChatNew',
      click: vi.fn().mockResolvedValue(undefined),
    }
    const consumeSideEffect = vi.fn().mockRejectedValue(new Error('capability already consumed'))
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
        startActionLog: () => ({ id: 'action-a' }),
        failActionLog: vi.fn(),
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => 'https://app-blog.csdn.net/csdn/aiChatNew',
      } as any,
      null,
      {
        classifyAction: vi.fn().mockResolvedValue({
          kind: 'allow-once',
          sideEffectKey: 'effect-a',
        }),
        consumeSideEffect,
        observeSideEffect: vi.fn().mockResolvedValue(undefined),
      } as any,
    )
    const context = {
      conversationId: 'conversation-a',
      workspaceKey: '/workspace/a',
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath: '/workspace/a',
        workspaceKey: '/workspace/a',
      },
    }

    await expect(
      module.execute('browser_click', { selector: '#publish' }, context),
    ).rejects.toThrow('capability already consumed')
    expect(consumeSideEffect).toHaveBeenCalledOnce()
    expect(page.click).not.toHaveBeenCalled()
  })

  it.each([
    ['quota', 'click'],
    ['not-actionable', 'click'],
    ['before-persist', 'click'],
    ['after-persist', 'click'],
    ['before-persist', 'frame_execute'],
    ['after-persist', 'frame_execute'],
  ] as const)('never dispatches after cancellation %s (%s)', async (phase, action) => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '发布 CSDN 文章',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://mp.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    }
    const page = {
      url: () => 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      click: vi.fn(),
      frameLocator: vi.fn(),
      locator: vi.fn(() => ({
        click: vi.fn(async (options: { trial: boolean; timeout: number }) => {
          expect(options).toEqual({ trial: true, timeout: 5_000 })
          if (phase === 'not-actionable') throw new Error('发布按钮位于视口外，尚未点击')
        }),
      })),
    }
    const consumeSideEffect = vi.fn().mockResolvedValue(undefined)
    const assertSideEffectDispatchAllowed = vi.fn(async () => {
      const guard = () => {
        throw new Error('网页副作用派发前授权已被取消、接管或改代')
      }
      if (phase === 'quota') throw Error('今日发文额度已用完')
      if (phase === 'before-persist') guard()
      return guard
    })
    const observeSideEffect = vi.fn().mockResolvedValue(undefined)
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
        startActionLog: () => ({ id: 'action-a' }),
        failActionLog: vi.fn(),
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => page.url(),
      } as any,
      null,
      {
        classifyAction: vi.fn().mockResolvedValue({
          kind: 'allow-once',
          sideEffectKey: 'effect-a',
          consumeAtDispatch: phase === 'quota',
        }),
        consumeSideEffect,
        assertSideEffectDispatchAllowed,
        observeSideEffect,
      } as any,
    )

    await expect(
      module.execute(
        `browser_${action}`,
        action === 'click'
          ? { selector: '#publish' }
          : {
              frameSelector: 'iframe.cke_wysiwyg_frame',
              frameAction: 'fill',
              selector: 'body.cke_editable[contenteditable="true"]',
              value: '正文',
            },
        {
          conversationId: 'conversation-a',
          workspaceKey: '/workspace/a',
          articlePublishingPolicy: {
            origin: 'article-publishing',
            workspaceId: 'workspace-a',
            affairId: 'affair-a',
            attemptId: 'attempt-a',
            executionGeneration: 1,
            launchOperationId: 'launch-a',
          },
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace/a',
            workspaceKey: '/workspace/a',
          },
        },
      ),
    ).rejects.toThrow(
      phase === 'quota' ? '额度已用完' : phase === 'not-actionable' ? '尚未点击' : '授权已被取消',
    )
    if (phase === 'quota') {
      expect(consumeSideEffect).not.toHaveBeenCalled()
      expect(observeSideEffect).not.toHaveBeenCalled()
      expect(page.click).not.toHaveBeenCalled()
      return
    }
    expect(consumeSideEffect).toHaveBeenCalledOnce()
    expect(assertSideEffectDispatchAllowed).toHaveBeenCalledTimes(
      phase === 'not-actionable' ? 0 : 1,
    )
    expect(page.click).not.toHaveBeenCalled()
    expect(page.frameLocator).not.toHaveBeenCalled()
    expect(observeSideEffect).toHaveBeenCalledWith(
      accountTask,
      'effect-a',
      'rejected',
      expect.any(Object),
    )
  })

  it('pauses and persists a handoff returned by the article policy', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '发布 CSDN 文章',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://mp.csdn.net', 'https://app-blog.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    }
    const page = {
      url: () => 'https://app-blog.csdn.net/csdn/aiChatNew',
      click: vi.fn(),
    }
    const pauseForTakeover = vi.fn()
    const recordHandoff = vi.fn().mockResolvedValue(undefined)
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
        pauseForTakeover,
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => 'https://app-blog.csdn.net/csdn/aiChatNew',
      } as any,
      null,
      {
        classifyAction: vi.fn().mockResolvedValue({
          kind: 'handoff',
          reason: '版权声明必须由用户处理',
        }),
        recordHandoff,
      } as any,
    )

    await expect(
      module.execute(
        'browser_click',
        {
          selector: 'button:has-text("确认原创")',
        },
        {
          conversationId: 'conversation-a',
          workspaceKey: '/workspace/a',
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace/a',
            workspaceKey: '/workspace/a',
          },
        },
      ),
    ).rejects.toThrow('版权声明必须由用户处理')
    expect(pauseForTakeover).toHaveBeenCalledWith('task-a', '版权声明必须由用户处理')
    expect(recordHandoff).toHaveBeenCalled()
    expect(page.click).not.toHaveBeenCalled()
  })

  it('does not disguise an article Runtime mismatch as a human webpage handoff', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '发布 CSDN 文章',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://mp.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    }
    const page = {
      url: () => 'https://mp.csdn.net/mp_blog/creation/editor/1',
      title: vi.fn(),
    }
    const pauseForTakeover = vi.fn()
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
        pauseForTakeover,
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => page.url(),
      } as any,
      null,
      {
        classifyAction: vi.fn().mockResolvedValue({
          kind: 'runtime-error',
          reason: '文章发布任务状态已过期或与当前 Agent 不一致',
        }),
      } as any,
    )

    await expect(
      module.execute(
        'browser_title',
        {},
        {
          conversationId: 'conversation-a',
          workspaceKey: '/workspace/a',
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace/a',
            workspaceKey: '/workspace/a',
          },
        },
      ),
    ).rejects.toThrow('状态已过期')
    expect(pauseForTakeover).not.toHaveBeenCalled()
    expect(page.title).not.toHaveBeenCalled()
  })

  it('does not turn an unknown adapter result into a human handoff', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '发布 CSDN 文章',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://mp.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    }
    const page = { url: () => 'https://mp.csdn.net/mp_blog/creation/editor/1', click: vi.fn() }
    const pauseForTakeover = vi.fn()
    const recordHandoff = vi.fn()
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
        pauseForTakeover,
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => page.url(),
      } as any,
      null,
      {
        classifyAction: vi.fn().mockResolvedValue({
          kind: 'unknown',
          reason: 'csdn@1 未识别当前控件',
        }),
        recordHandoff,
      } as any,
    )

    await expect(
      module.execute(
        'browser_click',
        { selector: '#unknown' },
        {
          conversationId: 'conversation-a',
          workspaceKey: '/workspace/a',
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace/a',
            workspaceKey: '/workspace/a',
          },
        },
      ),
    ).rejects.toThrow('内部适配器或执行状态问题')
    expect(pauseForTakeover).not.toHaveBeenCalled()
    expect(recordHandoff).not.toHaveBeenCalled()
    expect(page.click).not.toHaveBeenCalled()
  })

  it('requires a fresh read before writing after human handback', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: '继续办理',
      status: 'running',
      reobservationRequired: true,
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://example.com'],
      },
    }
    const page = { url: () => 'https://example.com/form', fill: vi.fn() }
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => 'https://example.com/form',
      } as any,
    )

    await expect(
      module.execute(
        'browser_fill',
        { selector: '#name', value: '张三公司' },
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).rejects.toThrow('必须先截图或读取当前页面')
    expect(page.fill).not.toHaveBeenCalled()
  })

  it('uses the shared re-observation allowlist and rejects actions without Page observation', async () => {
    const task = {
      id: 'task-a',
      tabId: 'browser-a',
      goal: 'recover',
      status: 'running',
      reobservationRequired: true,
      startedAt: 1,
      downloadIds: [],
      correlation: { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
    }
    const module = new BrowserToolModule(
      {
        getPage: () => null,
        getPageById: () => null,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => task,
        assertCanRunAction: () => task,
      } as any,
      {
        getViewProfileId: () => null,
        getViewWorkspaceKey: () => '/workspace/a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => 'https://example.com/',
      } as any,
    )

    await expect(
      module.execute(
        'browser_download_info',
        { downloadId: 'download-a' },
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).rejects.toThrow('必须先截图或读取当前页面')
    await expect(
      module.execute(
        'browser_get_tab_info',
        {},
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).rejects.toThrow('必须先截图或读取当前页面')
  })

  it('does not return full HTML or read secret fields from a registered account page', async () => {
    const accountTask = {
      id: 'task-a',
      tabId: 'account-tab',
      goal: 'read status',
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://example.com'],
      },
    }
    const page = {
      url: () => 'https://example.com/status',
      locator: () => ({ evaluate: vi.fn().mockResolvedValue(true) }),
      content: vi.fn(),
      inputValue: vi.fn(),
    }
    const module = new BrowserToolModule(
      {
        getPage: () => page,
        getPageById: () => page,
        switchToPage: vi.fn().mockResolvedValue(undefined),
      } as any,
      {
        getActiveTaskForConversation: () => accountTask,
        assertCanRunAction: () => accountTask,
      } as any,
      {
        getViewWorkspaceKey: () => '/workspace/a',
        getViewProfileId: () => 'profile-a',
        isWorkspaceActive: () => true,
        setActive: vi.fn(),
        getCurrentURL: () => 'https://example.com/status',
      } as any,
    )
    const context = { conversationId: 'conversation-a', workspaceKey: '/workspace/a' }

    await expect(module.execute('browser_extract', {}, context)).rejects.toThrow(
      '不能返回整页 HTML',
    )
    await expect(
      module.execute('browser_input_value', { selector: '#password' }, context),
    ).rejects.toThrow('不能读取密码')
    expect(page.content).not.toHaveBeenCalled()
    expect(page.inputValue).not.toHaveBeenCalled()
  })

  it('navigate uses the visible BrowserManager view instead of a hidden Playwright page', async () => {
    const page = { isClosed: () => false, url: () => 'https://www.zhihu.com/signin' }
    let claimed = false
    const bridge = {
      getPage: () => (claimed ? page : null),
      getPageById: () => (claimed ? page : null),
      getActiveTabId: () => 'hidden-tab',
      switchToPage: vi
        .fn()
        .mockRejectedValueOnce(new Error('not claimed'))
        .mockResolvedValue(undefined),
    }
    const browserManager = {
      getActiveViewId: () => 'visible-tab',
      setActive: vi.fn(),
      navigate: vi.fn().mockResolvedValue(undefined),
      ensurePlaywrightPage: vi.fn().mockImplementation(async () => {
        claimed = true
      }),
      getCurrentURL: () => 'https://www.zhihu.com/signin',
      getTitle: () => '知乎 - 有问题，就会有答案',
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    const result = await module.execute('browser_navigate', {
      url: 'https://www.zhihu.com/signin',
    })

    expect(browserManager.setActive).not.toHaveBeenCalled()
    expect(browserManager.navigate).toHaveBeenCalledWith(
      'visible-tab',
      'https://www.zhihu.com/signin',
      expect.objectContaining({ timeoutMs: 30_000 }),
    )
    expect(result).toEqual({
      tabId: 'visible-tab',
      url: 'https://www.zhihu.com/signin',
      title: '知乎 - 有问题，就会有答案',
    })
  })

  it('list tabs reads visible BrowserManager views before Playwright claim completes', async () => {
    const bridge = {
      getPage: () => null,
      getActiveTabId: () => null,
      switchToPage: vi.fn().mockRejectedValue(new Error('not claimed')),
    }
    const browserManager = {
      waitForActiveView: vi.fn().mockResolvedValue('visible-tab'),
      getActiveViewId: () => 'visible-tab',
      setActive: vi.fn(),
      listViews: () => [{ tabId: 'visible-tab', url: 'https://www.baidu.com/', title: '百度一下' }],
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(module.execute('browser_list_tabs', {})).resolves.toEqual({
      tabs: [{ tabId: 'visible-tab', url: 'https://www.baidu.com/', title: '百度一下' }],
      activeTabId: 'visible-tab',
    })
    expect(browserManager.waitForActiveView).not.toHaveBeenCalled()
  })

  it('list tabs does not create a browser when the workspace has none', async () => {
    const browserManager = {
      getViewIdForWorkspace: vi.fn().mockReturnValue(null),
      openWorkspaceTab: vi.fn(),
      listViewsForWorkspace: vi.fn().mockReturnValue([]),
    }
    const module = new BrowserToolModule(mockBridge, null, browserManager as any)

    await expect(
      module.execute(
        'browser_list_tabs',
        {},
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).resolves.toEqual({ tabs: [], activeTabId: null })
    expect(browserManager.openWorkspaceTab).not.toHaveBeenCalled()
  })

  it('lets an Agent without an account use the ordinary browser session', async () => {
    const page = { isClosed: () => false, url: () => 'https://example.com/' }
    let claimed = false
    const bridge = {
      getPage: () => (claimed ? page : null),
      getPageById: () => (claimed ? page : null),
      getActiveTabId: () => null,
      switchToPage: vi
        .fn()
        .mockRejectedValueOnce(new Error('not claimed yet'))
        .mockResolvedValue(undefined),
    }
    const browserTaskRuntime = createBrowserRuntime()
    vi.spyOn(browserTaskRuntime, 'startTask')
    const browserManager = {
      getViewIdForWorkspace: vi.fn().mockReturnValue(null),
      openWorkspaceTab: vi.fn().mockResolvedValue('browser-a'),
      isWorkspaceActive: vi.fn().mockReturnValue(true),
      setActive: vi.fn(),
      navigate: vi.fn().mockResolvedValue(undefined),
      getCurrentURL: vi.fn().mockReturnValue('https://example.com/'),
      getTitle: vi.fn().mockReturnValue('Example'),
      getViewProfileId: vi.fn().mockReturnValue(null),
      ensurePlaywrightPage: vi.fn().mockImplementation(async () => {
        claimed = true
      }),
    }
    const module = new BrowserToolModule(
      bridge as any,
      browserTaskRuntime as any,
      browserManager as any,
      null,
    )

    await expect(
      module.execute(
        'browser_navigate',
        { url: 'https://example.com/' },
        {
          conversationId: 'conversation-a',
          workspaceKey: '/workspace/a',
          agentRunId: 'run-a',
          agentGoal: '  用浏览器打开\n  Example  ',
        },
      ),
    ).resolves.toEqual({
      tabId: 'browser-a',
      url: 'https://example.com/',
      title: 'Example',
    })
    expect(browserManager.openWorkspaceTab).toHaveBeenCalledWith(
      '/workspace/a',
      'about:blank',
      undefined,
    )
    expect(browserTaskRuntime.startTask).toHaveBeenCalledWith({
      tabId: 'browser-a',
      goal: '用浏览器打开 Example',
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: null,
      },
    })
  })

  it('does not let a browser-scoped Agent bypass web_account_open on a registered profile', async () => {
    const browserTaskRuntime = {
      getActiveTaskForConversation: vi.fn().mockReturnValue(null),
      startTask: vi.fn(),
    }
    const browserManager = {
      openWorkspaceTab: vi.fn().mockResolvedValue('registered-tab'),
      getViewProfileId: () => 'registered-profile',
    }
    const module = new BrowserToolModule(
      mockBridge,
      browserTaskRuntime as any,
      browserManager as any,
      { resolveAccountIdByProfile: () => 'account-a' } as any,
    )

    await expect(
      module.execute(
        'browser_navigate',
        { url: 'https://example.com/' },
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).rejects.toThrow('账号归属与关联页面不一致')
    expect(browserTaskRuntime.startTask).not.toHaveBeenCalled()
  })

  it('opens a separate task tab instead of navigating the user’s unmounted page', async () => {
    const page = { url: () => 'https://www.jlc.com/', isClosed: () => false }
    const bridge = {
      getPage: () => page,
      getPageById: () => page,
      getActiveTabId: () => null,
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserTaskRuntime = createBrowserRuntime()
    vi.spyOn(browserTaskRuntime, 'startTask')
    const browserManager = {
      getViewIdForWorkspace: vi.fn(() => 'draft-tab'),
      openWorkspaceTab: vi.fn().mockResolvedValue('fresh-tab'),
      isWorkspaceActive: vi.fn().mockReturnValue(true),
      setActive: vi.fn(),
      navigate: vi.fn().mockResolvedValue(undefined),
      getCurrentURL: vi.fn().mockReturnValue('https://www.jlc.com/'),
      getTitle: vi.fn().mockReturnValue('嘉立创'),
      getViewProfileId: vi.fn(() => 'web-draft-a'),
      ensurePlaywrightPage: vi.fn().mockResolvedValue(undefined),
    }
    const module = new BrowserToolModule(
      bridge as any,
      browserTaskRuntime as any,
      browserManager as any,
      {
        resolveAccountIdByProfile: () => null,
      } as any,
    )

    await expect(
      module.execute(
        'browser_navigate',
        { url: 'https://www.jlc.com/' },
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).resolves.toMatchObject({ tabId: 'fresh-tab' })
    expect(browserManager.getViewIdForWorkspace).not.toHaveBeenCalled()
    expect(browserManager.navigate).toHaveBeenCalledWith(
      'fresh-tab',
      'https://www.jlc.com/',
      expect.objectContaining({ timeoutMs: 30_000 }),
    )
    expect(browserTaskRuntime.startTask).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 'fresh-tab' }),
    )
  })

  describe('本地交互任务派生网页', () => {
    function setup(saved: boolean) {
      const runtime = createBrowserRuntime()
      const workspaceKey = '/workspace'
      const context = {
        conversationId: 'chat',
        agentRunId: 'run',
        workspaceKey,
        trustedWorkspace: { kind: 'local' as const, workspaceKey, rootPath: workspaceKey },
      }
      const url = 'https://register.example.com/list'
      const original = runtime.startTask({
        tabId: 'mounted',
        goal: '查看列表',
        correlation: {
          workspaceKey,
          conversationId: 'chat',
          agentRunId: 'run',
          agentSessionRef: 'ref',
          profileId: 'p',
        },
      })
      const manager = {
        getViewWorkspaceKey: () => workspaceKey,
        getCurrentURL: (id: string) =>
          id === 'mounted' ? 'https://register.example.com/home' : url,
        getViewAccountId: () => (saved ? 'account' : null),
        getViewProfileId: (_id: string) => 'p',
        openWorkspaceTab: vi.fn().mockResolvedValue('child'),
      }
      const service = {
        resolveAccountIdByProfile: () => (saved ? 'account' : null),
        resolveLaunch: () => ({ success: true, data: { browserProfileId: 'p', entryUrl: url } }),
      }
      const tools = new BrowserToolModule(mockBridge, runtime, manager as never, service as never)
      return { runtime, original, context, manager, tools, url }
    }
    it.each([true, false])('从挂载页首次新建就沿用登录，已保存=%s', async (saved) => {
      const { runtime, original, context, manager, tools, url } = setup(saved)
      await tools.execute('browser_new_tab', { url, profileId: 'forged' }, context)
      expect(manager.openWorkspaceTab).toHaveBeenCalledWith(context.workspaceKey, url, undefined, {
        sourceTabId: 'mounted',
        profileId: 'p',
        accountId: saved ? 'account' : undefined,
      })
      const child = runtime.getActiveTaskForConversation('chat')!
      expect(child.tabId).toBe('child')
      expect(child.correlation?.profileId).toBe('p')
      expect(child.correlation?.accountId).toBe(saved ? 'account' : undefined)
      expect(runtime.getTask(original.id)?.status).toBe('completed')
      if (saved) {
        expect(child.correlation?.allowedOrigins).toEqual(['https://register.example.com'])
        expect(() =>
          runtime.startTask({
            tabId: 'conflict',
            goal: '读取',
            correlation: { ...child.correlation!, conversationId: 'other' },
          }),
        ).toThrow('另一个 Agent')
      }
    })
    it('挂载登记页后派生同站官网，保留来源账号和登录环境', async () => {
      const { tools, context, manager, runtime } = setup(true)
      const url = 'https://www.example.com/'
      await tools.execute('browser_new_tab', { url }, context)
      expect(manager.openWorkspaceTab).toHaveBeenCalledWith(context.workspaceKey, url, undefined, {
        sourceTabId: 'mounted',
        profileId: 'p',
        accountId: 'account',
      })
      expect(runtime.getActiveTaskForConversation('chat')?.correlation?.allowedSiteKey).toBe(
        'https://example.com',
      )
    })
    it('挂载页派生另一个站点不传递原账号', async () => {
      const { tools, context, manager } = setup(true)
      await expect(
        tools.execute('browser_new_tab', { url: 'https://www.example.com.evil.net/' }, context),
      ).rejects.toThrow('账号归属')
      expect(manager.openWorkspaceTab).toHaveBeenCalledWith(
        context.workspaceKey,
        'https://www.example.com.evil.net/',
        undefined,
      )
    })
    it('派生途中 Profile 变化不替换原任务', async () => {
      const { tools, context, manager, runtime, original, url } = setup(false)
      manager.getViewProfileId = (id) => (id === 'child' ? 'other' : 'p')
      await expect(tools.execute('browser_new_tab', { url }, context)).rejects.toThrow(
        '登录环境已改变',
      )
      expect(runtime.getActiveTaskForConversation('chat')?.id).toBe(original.id)
    })
    it('跨站新页不继承来源登录', async () => {
      const { tools, context, manager } = setup(false)
      const url = 'https://different.test/'
      await tools.execute('browser_new_tab', { url }, context)
      expect(manager.openWorkspaceTab).toHaveBeenCalledWith(context.workspaceKey, url, undefined)
    })
  })

  it('keeps one real BrowserTask across new tab, fill, click, saving the account and continuing', async () => {
    const runtime = createBrowserRuntime()
    const context = { conversationId: 'chat', agentRunId: 'run', workspaceKey: '/workspace' }
    const url = 'https://example.test/editor'
    let saved = false
    const page = {
      url: () => url,
      fill: vi.fn(),
      click: vi.fn(),
      title: async () => 'Editor',
      locator: (selector: string) => ({
        count: async () => 1,
        evaluate: async () => (selector === '#text' ? false : { sensitive: false, label: '展开' }),
      }),
    }
    const bridge = { getPageById: () => page, switchToPage: vi.fn() }
    const manager = {
      getViewIdForWorkspace: () => null,
      getViewWorkspaceKey: () => context.workspaceKey,
      getViewAccountId: () => (saved ? 'account' : null),
      getViewProfileId: () => 'profile',
      openWorkspaceTab: vi.fn().mockResolvedValue('workbench-tab'),
      getCurrentURL: () => url,
    }
    const service = {
      resolveAccountIdByProfile: () => (saved ? 'account' : null),
      resolveLaunch: () => ({
        success: true,
        data: { entryUrl: url, browserProfileId: 'profile' },
      }),
    }
    const module = new BrowserToolModule(
      bridge as never,
      runtime,
      manager as never,
      service as never,
    )
    await expect(module.execute('browser_new_tab', { url }, context)).resolves.toEqual({
      tabId: 'workbench-tab',
      url,
    })
    expect(manager.openWorkspaceTab).toHaveBeenCalledWith('/workspace', url, undefined)
    const task = runtime.getActiveTaskForConversation('chat')!
    expect(task.correlation?.profileId).toBe('profile')
    await expect(
      module.getExecutionPolicy('browser_click', { selector: '#expand' }, context),
    ).resolves.toMatchObject({ authorizationSatisfied: true })
    await expect(
      module.getExecutionPolicy('browser_fill', { selector: '#text' }, context),
    ).resolves.toMatchObject({ authorizationSatisfied: true })
    await module.execute('browser_fill', { selector: '#text', value: 'first' }, context)
    await module.execute('browser_click', { selector: '#expand' }, context)
    saved = true
    await module.execute('browser_fill', { selector: '#text', value: 'second' }, context)
    await module.execute('browser_click', { selector: '#expand' }, context)
    expect(runtime.getActiveTaskForConversation('chat')).toMatchObject({
      id: task.id,
      tabId: 'workbench-tab',
      correlation: {
        accountId: 'account',
        profileId: 'profile',
        allowedOrigins: ['https://example.test'],
      },
    })
    expect(page.click).toHaveBeenCalledTimes(2)
    expect(page.fill).toHaveBeenCalledTimes(2)
    expect(runtime.listActionLogs(task.id).map((log) => log.status)).toEqual(
      Array(5).fill('succeeded'),
    )
  })

  it('keeps the current task until the requested new page is bound and redacts login redirects', async () => {
    const runtime = createBrowserRuntime()
    const context = { conversationId: 'chat', agentRunId: 'run', workspaceKey: '/workspace' }
    const task = runtime.startTask({
      tabId: 'first',
      goal: 'read',
      correlation: { ...context, agentSessionRef: null, profileId: 'draft-a' },
    })
    const url = 'https://example.test/callback?code=fixture-code&item=12#access_token=fixture-token'
    let registered = true
    const manager = {
      getViewWorkspaceKey: () => context.workspaceKey,
      getViewProfileId: () => 'draft-b',
      getViewAccountId: () => (registered ? 'other-account' : null),
      openWorkspaceTab: vi.fn().mockResolvedValue('second'),
      getCurrentURL: () => url,
    }
    const module = new BrowserToolModule(
      mockBridge,
      runtime,
      manager as never,
      {
        resolveAccountIdByProfile: () => (registered ? 'other-account' : null),
      } as never,
    )
    await expect(module.execute('browser_new_tab', { url }, context)).rejects.toThrow('账号归属')
    expect(runtime.getActiveTaskForConversation('chat')?.id).toBe(task.id)
    registered = false
    const response = await module.execute('browser_new_tab', { url }, context)
    expect(manager.openWorkspaceTab).toHaveBeenCalledWith(context.workspaceKey, url, undefined)
    expect(runtime.getTask(task.id)?.status).toBe('completed')
    const next = runtime.getActiveTaskForConversation('chat')!
    expect(next.tabId).toBe('second')
    for (const value of [
      JSON.stringify(response),
      runtime.listActionLogs(next.id)[0].paramsSummary,
    ]) {
      expect(value).toContain('item=12')
      expect(value).not.toContain('fixture-')
    }
  })

  it('checks unsaved pages for secret fields and final actions before dispatch', async () => {
    const runtime = createBrowserRuntime()
    const context = { conversationId: 'chat', agentRunId: 'run', workspaceKey: '/workspace' }
    runtime.startTask({
      tabId: 'draft',
      goal: 'read',
      correlation: { ...context, profileId: 'profile', agentSessionRef: null },
    })
    const url = 'https://example.test/editor'
    const page = {
      url: () => url,
      inputValue: vi.fn(),
      fill: vi.fn(),
      click: vi.fn(),
      locator: (selector: string) => ({
        count: async () => 1,
        evaluate: async () => {
          if (selector === '#stale') throw new Error('context destroyed')
          return selector === '#pay' ? { sensitive: true, label: '付款' } : true
        },
      }),
    }
    const module = new BrowserToolModule(
      { getPageById: () => page, switchToPage: vi.fn() } as never,
      runtime,
      {
        getViewIdForWorkspace: () => 'draft',
        getViewWorkspaceKey: () => context.workspaceKey,
        getViewProfileId: () => 'profile',
        getCurrentURL: () => url,
      } as never,
      { resolveAccountIdByProfile: () => null } as never,
    )
    await expect(
      module.execute('browser_input_value', { selector: '#password' }, context),
    ).rejects.toThrow('不能读取密码')
    await expect(
      module.execute('browser_fill', { selector: '#stale', value: 'fixture' }, context),
    ).rejects.toThrow('未能核验输入框')
    expect(runtime.getActiveTaskForConversation('chat')?.status).toBe('running')
    await expect(
      module.execute('browser_fill', { selector: '#otp', value: 'fixture' }, context),
    ).rejects.toThrow('不能填写密码')
    const paused = runtime.getActiveTaskForConversation('chat')!
    expect(paused.status).toBe('paused')
    runtime.resumeTask(paused.id)
    runtime.markReobserved(paused.id)
    await expect(module.execute('browser_evaluate', {}, context)).rejects.toThrow('不开放 evaluate')
    await expect(module.execute('browser_click', { selector: '#pay' }, context)).rejects.toThrow(
      '付款',
    )
    expect(runtime.getActiveTaskForConversation('chat')?.status).toBe('paused')
    expect(page.inputValue).not.toHaveBeenCalled()
    expect(page.fill).not.toHaveBeenCalled()
    expect(page.click).not.toHaveBeenCalled()
  })

  it('keeps the owner of a draft and rejects late dispatches from an old run', async () => {
    const runtime = createBrowserRuntime()
    const context = { conversationId: 'chat', agentRunId: 'run', workspaceKey: '/workspace' }
    const url = 'https://example.test/editor'
    const correlation = { ...context, profileId: 'profile', agentSessionRef: null }
    const task = runtime.startTask({ tabId: 'draft', goal: 'read', correlation })
    const page = {
      url: () => url,
      click: vi.fn(),
      locator: () => ({
        count: async () => 1,
        evaluate: async () => {
          runtime.finishTask(task.id)
          return { sensitive: false, label: '展开' }
        },
      }),
    }
    const bridge = { getPageById: () => page, switchToPage: vi.fn() }
    const module = new BrowserToolModule(
      bridge as never,
      runtime,
      {
        getViewIdForWorkspace: () => 'draft',
        getViewWorkspaceKey: () => context.workspaceKey,
        getViewProfileId: () => 'profile',
        getCurrentURL: () => url,
      } as never,
      { resolveAccountIdByProfile: () => null } as never,
    )
    await expect(
      module.execute(
        'browser_click',
        { selector: '#expand' },
        { ...context, conversationId: 'other' },
      ),
    ).rejects.toThrow('请用户挂载目标网页')
    await expect(
      module.execute('browser_click', { selector: '#expand' }, { ...context, agentRunId: 'old' }),
    ).rejects.toThrow('过期操作')
    expect(bridge.switchToPage).not.toHaveBeenCalled()
    expect(runtime.getActiveTaskForTab('draft')?.id).toBe(task.id)
    await expect(module.execute('browser_click', { selector: '#expand' }, context)).rejects.toThrow(
      '过期操作',
    )
    expect(page.click).not.toHaveBeenCalled()
  })

  it('keeps unverifiable isolated profiles fail-closed', async () => {
    const browserTaskRuntime = {
      getActiveTaskForConversation: vi.fn().mockReturnValue(null),
      startTask: vi.fn(),
    }
    const browserManager = {
      openWorkspaceTab: vi.fn().mockResolvedValue('draft-tab'),
      getViewProfileId: () => 'web-draft-a',
    }
    const context = { conversationId: 'conversation-a', workspaceKey: '/workspace/a' }
    const unavailableModule = new BrowserToolModule(
      mockBridge,
      browserTaskRuntime as any,
      browserManager as any,
      null,
    )
    await expect(
      unavailableModule.execute('browser_navigate', { url: 'https://example.com/' }, context),
    ).rejects.toThrow('无法验证当前隔离登录环境')
    expect(browserTaskRuntime.startTask).not.toHaveBeenCalled()
  })

  it('interaction actions claim the visible page and retry automatically', async () => {
    const page = {
      url: () => 'https://www.zhihu.com/signin',
      click: vi.fn().mockResolvedValue(undefined),
    }
    let claimed = false
    const bridge = {
      getPage: () => (claimed ? page : null),
      getActiveTabId: () => null,
      switchToPage: vi
        .fn()
        .mockRejectedValueOnce(new Error('not claimed'))
        .mockResolvedValue(undefined),
    }
    const browserManager = {
      waitForActiveView: vi.fn().mockResolvedValue('visible-tab'),
      getActiveViewId: () => 'visible-tab',
      setActive: vi.fn(),
      ensurePlaywrightPage: vi.fn().mockImplementation(async () => {
        claimed = true
      }),
      getCurrentURL: () => 'https://www.zhihu.com/signin',
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await module.execute('browser_click', { selector: '#login' })

    expect(browserManager.ensurePlaywrightPage).toHaveBeenCalledWith('visible-tab')
    expect(bridge.switchToPage).toHaveBeenCalledTimes(2)
    expect(page.click).toHaveBeenCalledWith('#login')
  })

  it('marks a dispatched write result unknown after a transport loss without replaying it', async () => {
    const task = {
      id: 'task-a',
      tabId: 'visible-tab',
      goal: 'click once',
      status: 'running',
      startedAt: 1,
      downloadIds: [],
    }
    const page = {
      url: () => 'https://example.com/',
      click: vi.fn().mockRejectedValue(new Error('Target closed after dispatch')),
    }
    const markActionResultUnknown = vi.fn()
    const bridge = {
      getPage: () => page,
      getPageById: () => page,
      getActiveTabId: () => 'visible-tab',
      getConnectionGeneration: () => 3,
      isConnectionLoss: () => true,
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const runtime = {
      assertCanRunAction: () => task,
      startActionLog: () => ({ id: 'log-a' }),
      failActionLog: vi.fn(),
      markActionResultUnknown,
    }
    const manager = {
      getActiveViewId: () => 'visible-tab',
      setActive: vi.fn(),
      getCurrentURL: () => 'https://example.com/',
    }
    const module = new BrowserToolModule(bridge as any, runtime as any, manager as any)

    await expect(module.execute('browser_click', { selector: '#submit' })).rejects.toMatchObject({
      code: 'action_result_unknown_after_disconnect',
    })
    expect(page.click).toHaveBeenCalledTimes(1)
    expect(markActionResultUnknown).toHaveBeenCalledWith(
      'task-a',
      expect.stringContaining('结果未知'),
    )
  })

  it.each([
    ['browser_navigate', 'navigate', { url: 'https://example.com/next' }],
    ['browser_go_back', 'goBack', {}],
    ['browser_go_forward', 'goForward', {}],
    ['browser_reload', 'reload', {}],
    ['browser_reload', 'reload', { ignoreCache: true }],
  ])(
    'checks automation binding after %s and never replays it',
    async (toolName, method, params) => {
      const bridge = {
        getPage: () => null,
        getPageById: () => null,
        getActiveTabId: () => 'visible-tab',
        switchToPage: vi.fn().mockResolvedValue(undefined),
      }
      const command = vi.fn().mockResolvedValue(undefined)
      const manager = {
        getActiveViewId: () => 'visible-tab',
        setActive: vi.fn(),
        [method]: command,
        ensurePlaywrightPage: vi.fn().mockRejectedValue(new Error('contexts=0')),
        getCurrentURL: () => 'https://example.com/next',
        getTitle: () => 'Example',
      }
      const module = new BrowserToolModule(bridge as any, null, manager as any)

      await expect(module.execute(toolName, params)).rejects.toMatchObject({
        code: 'browser_automation_unavailable',
        commandDispatched: true,
      })
      expect(command).toHaveBeenCalledTimes(1)
      if (toolName === 'browser_reload')
        expect(command).toHaveBeenCalledWith(
          'visible-tab',
          'ignoreCache' in params && params.ignoreCache === true,
        )
    },
  )

  it('keeps automation attached to a Browser View owned by an auxiliary window', async () => {
    const page = {
      url: () => 'https://detached.example/',
      click: vi.fn().mockResolvedValue(undefined),
    }
    const bridge = {
      getPage: () => page,
      getPageById: vi.fn().mockReturnValue(page),
      getActiveTabId: () => 'detached-tab',
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserManager = {
      getActiveViewId: () => null,
      getViewOwnerWindowId: vi.fn().mockReturnValue('aux-detached-tab'),
      setActiveForWindow: vi.fn(),
      setActive: vi.fn(),
      getCurrentURL: () => 'https://detached.example/',
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(module.execute('browser_click', { selector: '#download' })).resolves.toEqual({
      clicked: '#download',
    })

    expect(browserManager.setActiveForWindow).not.toHaveBeenCalled()
    expect(browserManager.setActive).not.toHaveBeenCalled()
    expect(bridge.switchToPage).toHaveBeenCalledWith('detached-tab')
    expect(page.click).toHaveBeenCalledWith('#download')
  })

  it('fails interaction actions when Playwright is pointed at a different page than the visible view', async () => {
    const page = {
      url: () => 'https://www.zhihu.com/signin',
      click: vi.fn(),
    }
    const bridge = {
      getPage: () => page,
      getActiveTabId: () => 'hidden-tab',
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserManager = {
      getActiveViewId: () => 'visible-tab',
      setActive: vi.fn(),
      getCurrentURL: () => 'https://www.baidu.com/',
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(module.execute('browser_click', { selector: '#login' })).rejects.toThrow(
      '浏览器自动化目标与可视页面不一致',
    )
    expect(page.click).not.toHaveBeenCalled()
  })

  it('never falls back to another project visible browser', async () => {
    const bridge = {
      getPage: () => ({ url: () => 'https://www.zhihu.com/signin' }),
      getActiveTabId: () => 'project-b-tab',
    }
    const browserManager = {
      openWorkspaceTab: vi.fn().mockResolvedValue(null),
      getViewIdForWorkspace: vi.fn().mockReturnValue(null),
      getActiveViewId: vi.fn().mockReturnValue('project-b-tab'),
      setActive: vi.fn(),
      navigate: vi.fn(),
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(
      module.execute(
        'browser_navigate',
        { url: 'https://www.zhihu.com/signin' },
        { conversationId: 'project-a-conversation', workspaceKey: '/workspace/a' },
      ),
    ).rejects.toThrow('浏览器资源未绑定到任务所属项目')
    expect(browserManager.setActive).not.toHaveBeenCalled()
    expect(browserManager.navigate).not.toHaveBeenCalled()
  })

  it('uses a background project view without attaching it to the current project UI', async () => {
    const page = { isClosed: () => false, url: () => 'https://a.example/next' }
    let claimed = false
    const bridge = {
      getPage: () => (claimed ? page : null),
      getPageById: () => (claimed ? page : null),
      getActiveTabId: () => 'project-b-tab',
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserManager = {
      openWorkspaceTab: vi.fn().mockResolvedValue('project-a-tab'),
      getViewIdForWorkspace: vi.fn().mockReturnValue('project-a-tab'),
      isWorkspaceActive: vi.fn().mockReturnValue(false),
      setActive: vi.fn(),
      navigate: vi.fn().mockResolvedValue(undefined),
      getCurrentURL: vi.fn().mockReturnValue('https://a.example/next'),
      getTitle: vi.fn().mockReturnValue('Project A'),
      ensurePlaywrightPage: vi.fn().mockImplementation(async () => {
        claimed = true
      }),
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(
      module.execute(
        'browser_navigate',
        { url: 'https://a.example/next' },
        { conversationId: 'project-a-conversation', workspaceKey: '/workspace/a' },
      ),
    ).resolves.toMatchObject({ tabId: 'project-a-tab', url: 'https://a.example/next' })
    expect(browserManager.setActive).not.toHaveBeenCalled()
    expect(bridge.switchToPage).toHaveBeenCalledWith('project-a-tab')
    expect(browserManager.navigate).toHaveBeenCalledWith(
      'project-a-tab',
      'https://a.example/next',
      expect.objectContaining({ timeoutMs: 30_000 }),
    )
  })

  it('keeps a running conversation on its task page while the UI activates another project', async () => {
    const projectAPage = {
      url: () => 'https://a.example/dashboard',
      title: vi.fn().mockResolvedValue('Project A'),
    }
    const projectBPage = {
      url: () => 'https://www.v2ex.com/invite/activate',
      title: vi.fn().mockResolvedValue('V2EX'),
    }
    const bridge = {
      getPage: () => projectBPage,
      getPageById: vi.fn((tabId: string) =>
        tabId === 'project-a-tab' ? projectAPage : projectBPage,
      ),
      getActiveTabId: () => 'project-b-tab',
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserTaskRuntime = createBrowserRuntime()
    browserTaskRuntime.startTask({
      tabId: 'project-a-tab',
      goal: 'read A',
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        profileId: null,
        agentRunId: 'run-a',
        agentSessionRef: null,
      },
    })
    const browserManager = {
      getViewProfileId: () => null,
      getViewWorkspaceKey: vi.fn((tabId: string) =>
        tabId === 'project-a-tab' ? '/workspace/a' : '/workspace/b',
      ),
      isWorkspaceActive: vi.fn().mockReturnValue(false),
      setActive: vi.fn(),
      getCurrentURL: vi.fn((tabId: string) =>
        tabId === 'project-a-tab'
          ? 'https://a.example/dashboard'
          : 'https://www.v2ex.com/invite/activate',
      ),
    }
    const module = new BrowserToolModule(
      bridge as any,
      browserTaskRuntime as any,
      browserManager as any,
    )

    await expect(
      module.execute(
        'browser_title',
        {},
        { conversationId: 'conversation-a', workspaceKey: '/workspace/a' },
      ),
    ).resolves.toEqual({ title: 'Project A' })
    expect(bridge.getPageById).toHaveBeenCalledWith('project-a-tab')
    expect(projectBPage.title).not.toHaveBeenCalled()
    expect(browserManager.setActive).not.toHaveBeenCalled()
  })

  it('rejects switching to a tab owned by another project', async () => {
    const bridge = {
      getPage: () => ({ url: () => 'https://a.example' }),
      getActiveTabId: () => 'project-a-tab',
      switchToPage: vi.fn().mockResolvedValue(undefined),
    }
    const browserManager = {
      openWorkspaceTab: vi.fn().mockResolvedValue('project-a-tab'),
      getViewIdForWorkspace: vi.fn().mockReturnValue('project-a-tab'),
      getViewWorkspaceKey: vi.fn((tabId: string) =>
        tabId === 'project-a-tab' ? '/workspace/a' : '/workspace/b',
      ),
      isWorkspaceActive: vi.fn().mockReturnValue(false),
      setActive: vi.fn(),
      getCurrentURL: vi.fn().mockReturnValue('https://a.example'),
    }
    const module = new BrowserToolModule(bridge as any, null, browserManager as any)

    await expect(
      module.execute(
        'browser_switch_tab',
        { tabId: 'project-b-tab' },
        { conversationId: 'project-a-conversation', workspaceKey: '/workspace/a' },
      ),
    ).rejects.toThrow('目标浏览器 Tab 不属于任务项目')
    expect(bridge.switchToPage).not.toHaveBeenCalledWith('project-b-tab')
  })

  it('rejects an upload before Playwright when FileService denies the Run path', async () => {
    const assertReadableFile = vi.fn().mockRejectedValue(new Error('OUTSIDE_WORKSPACE'))
    const ownerDeskFiles = {
      workspace: '/workspace/a',
      readRoots: [],
      deniedRoots: ['/workspace/b'],
    }
    const fileService = {
      withAccess: vi.fn((_context: unknown, operation: () => unknown) => operation()),
      assertReadableFile,
    }
    const bridge = {
      getPage: vi.fn(),
      getActiveTabId: vi.fn(),
    }
    const module = new BrowserToolModule(bridge as any, null, null, null, null, fileService as any)

    await expect(
      module.execute(
        'browser_upload_file',
        { selector: '#file', paths: ['/workspace/b/canary.txt'] },
        {
          ownerDeskFiles,
          trustedWorkspace: {
            kind: 'local',
            rootPath: '/workspace/a',
            workspaceKey: '/workspace/a',
          },
        },
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(fileService.withAccess).toHaveBeenCalledWith(
      expect.objectContaining({ ownerDeskFiles }),
      expect.any(Function),
    )
    expect(assertReadableFile).toHaveBeenCalledWith('/workspace/b/canary.txt')
    expect(bridge.getPage).not.toHaveBeenCalled()
  })

  describe('global run local files', () => {
    const fullGlobal = {
      permissionMode: 'full',
      agentBackend: 'codex',
      trustedWorkspace: { kind: 'global', workspaceKey: null, fullLocalAccess: true },
    } as const
    const setup = () => {
      const denied = () => vi.fn().mockRejectedValue(new Error('FILE_SERVICE_CHECK'))
      const fileService = {
        withAccess: vi.fn((_context: unknown, operation: () => unknown) => operation()),
        assertReadableFile: denied(),
        assertWritableTarget: denied(),
      }
      const bridge = { getPage: vi.fn(), getActiveTabId: vi.fn() }
      const module = new BrowserToolModule(
        bridge as any,
        null,
        null,
        null,
        null,
        fileService as any,
      )
      return { bridge, fileService, module }
    }

    it.each([
      [
        'browser_upload_file',
        { selector: '#file', paths: ['/Users/me/a.txt'] },
        'assertReadableFile' as const,
        '/Users/me/a.txt',
      ],
      [
        'browser_save_download',
        { path: '/Users/me/b.txt' },
        'assertWritableTarget' as const,
        '/Users/me/b.txt',
      ],
    ])('%s delegates absolute paths to FileService', async (tool, params, check, path) => {
      const { bridge, fileService, module } = setup()
      await expect(module.execute(tool, params, fullGlobal)).rejects.toThrow('FILE_SERVICE_CHECK')
      expect(fileService.withAccess).toHaveBeenCalledWith(
        expect.objectContaining({ trustedWorkspace: fullGlobal.trustedWorkspace }),
        expect.any(Function),
      )
      expect(fileService[check]).toHaveBeenCalledWith(path)
      expect(bridge.getPage).not.toHaveBeenCalled()
    })

    it.each([
      ['a relative path among absolute ones', ['/a.txt', 'b.txt'], {}],
      [
        'a missing host grant',
        ['/a.txt'],
        { trustedWorkspace: { kind: 'global', workspaceKey: null } },
      ],
      ['auto mode', ['/a.txt'], { permissionMode: 'auto' }],
      ['strict mode', ['/a.txt'], { permissionMode: 'strict' }],
    ] as const)('rejects %s even when arguments claim access', async (_label, paths, override) => {
      const { bridge, fileService, module } = setup()
      await expect(
        module.execute(
          'browser_upload_file',
          { selector: '#file', paths, fullLocalAccess: true },
          {
            ...fullGlobal,
            ...override,
          },
        ),
      ).rejects.toThrow('本次 Run 启动时固定的本地工作空间')
      expect(fileService.withAccess).not.toHaveBeenCalled()
      expect(bridge.getPage).not.toHaveBeenCalled()
    })
  })
})
