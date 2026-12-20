import { describe, expect, it } from 'vitest'
import {
  buildAgentDiagnosticMarkdown,
  redactDiagnosticValue,
  redactText,
  selectDiagnosticBrowserTask,
} from './agent-diagnostic-report'
import type { AgentMessage, AgentScope } from '../../types'
import type { BrowserTaskRun } from '@shared/ipc/browser'
import { createAgentConversationState } from '../agent-conversations/conversation-state'

const messages: AgentMessage[] = [
  {
    id: 'user-1',
    role: 'user',
    rawText: '我想登录知乎，手机号 13812345678，验证码: 123456',
    timestamp: new Date('2026-07-15T10:54:02+08:00').getTime(),
    content: [{ type: 'text', text: '我想登录知乎，手机号 13812345678，验证码: 123456' }],
    resources: [
      {
        id: 'image-1',
        kind: 'image',
        label: 'screen.png',
        detail: 'image/png · 3 B',
        ref: { type: 'image', mediaType: 'image/png', size: 3 },
      },
    ],
  },
  {
    id: 'assistant-1',
    role: 'assistant',
    rawText: '',
    timestamp: new Date('2026-07-15T10:54:04+08:00').getTime(),
    content: [
      {
        type: 'tool_use',
        id: 'tool-1',
        name: 'browser_fill',
        input: { selector: '#password', value: 'password=super-secret' },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tool-1',
        content: 'Timeout waiting for selector',
        is_error: true,
      },
    ],
  },
]

function minimalReportInput(scope: AgentScope): Parameters<typeof buildAgentDiagnosticMarkdown>[0] {
  return {
    generatedAt: new Date('2026-07-15T10:55:00+08:00').getTime(),
    appVersion: '0.1.1',
    platform: 'darwin',
    workspaceRef: null,
    conversation: null,
    messages: [],
    backendState: 'connected',
    permissionMode: 'auto',
    scope,
    browser: {
      tabId: null,
      url: null,
      title: null,
      profile: null,
      viewState: null,
    },
    browserTask: null,
    browserActionLogs: [],
    browserDownloads: [],
    pendingConfirmationCount: 0,
  }
}

describe('agent diagnostic report', () => {
  it('keeps decision, attribution and execution facts without the shell arguments or stdout', () => {
    const input = minimalReportInput({ kind: 'all' })
    input.messages = [
      {
        ...messages[1],
        content: [
          {
            type: 'tool_use',
            id: 'attempt-a',
            name: 'workspace_command',
            input: { command: 'cat confidential-marker.json' },
          },
          {
            type: 'tool_result',
            tool_use_id: 'attempt-a',
            is_error: true,
            content:
              '命令审批 · auto · AI_TIMEOUT · USER_ALLOWED_ONCE · EXEC_FAILED · 退出码 1\nprivate-marker',
          },
        ],
      },
    ]
    const report = buildAgentDiagnosticMarkdown(input)
    expect(report).toContain(
      'attempt-a 命令审批 · auto · AI_TIMEOUT · USER_ALLOWED_ONCE · EXEC_FAILED · 退出码 1',
    )
    expect(report).not.toContain('confidential-marker')
    expect(report).not.toContain('private-marker')
  })
  it('includes the classified compaction cause with credentials redacted', () => {
    const input = minimalReportInput({ kind: 'all' })
    input.conversation = createAgentConversationState('failed-compaction')
    input.conversation.contextCompaction = {
      status: 'failed',
      trigger: 'auto',
      preTokens: null,
      postTokens: null,
      errorCode: 'context_compaction_content_rejected',
      error: 'API Error: [1301] token=super-secret',
      updatedAt: 1,
    }
    const report = buildAgentDiagnosticMarkdown(input)
    expect(report).toContain('上下文压缩：failed')
    expect(report).toContain('压缩失败分类：context_compaction_content_rejected')
    expect(report).toContain('API Error: [1301]')
    expect(report).not.toContain('super-secret')
  })

  it('redacts sensitive values recursively', () => {
    expect(redactDiagnosticValue('cookie', 'sid=123')).toBe('[redacted]')
    expect(
      redactDiagnosticValue('input', {
        token: 'abc',
        phone: '13812345678',
        nested: { password: 'secret' },
      }),
    ).toEqual({
      token: '[redacted]',
      phone: '138****5678',
      nested: { password: '[redacted]' },
    })
  })

  it('redacts common sensitive text patterns', () => {
    const redacted = redactText('phone=13812345678 email=agent@example.com token=abcdef')
    expect(redacted).toContain('138****5678')
    expect(redacted).toContain('ag***@example.com')
    expect(redacted).toContain('token=[redacted:6 chars]')
    expect(redacted).not.toContain('abcdef')
  })

  it('builds a readable markdown report without leaking secrets', () => {
    const markdown = buildAgentDiagnosticMarkdown({
      generatedAt: new Date('2026-07-15T10:55:00+08:00').getTime(),
      appVersion: '0.1.1',
      platform: 'darwin',
      workspaceRef: null,
      conversation: {
        id: 'conv-1',
        title: '知乎操作会话',
        surface: 'assistant-panel',
        runtime: { location: 'local', transport: 'local', backend: 'cclink-studio-agent' },
        configuration: {
          schemaVersion: 1,
          roleRef: { roleId: 'default-assistant', version: 1 },
          revision: 1,
          updatedAt: 1,
        },
        configurationEvents: [],
        lastRunConfigurationReceipt: null,
        messages,
        input: '',
        loading: false,
        backendState: 'streaming',
        runStatus: 'running',
        activeRunId: 'run-1',
        sessionId: 'raw-agent-session-secret',
        streamingMessageId: null,
        lastCost: null,
        contextUsage: null,
        contextCompaction: {
          status: 'idle',
          trigger: null,
          preTokens: null,
          postTokens: null,
          error: null,
          updatedAt: null,
        },
        scope: { kind: 'browser', instanceId: 'tab-1' },
        mountedResources: [],
        mountedSkills: [],
        createdAt: 1,
        updatedAt: 2,
        archivedAt: null,
      },
      agentRuntime: {
        connected: true,
        busy: true,
        ready: true,
        runId: 'run-1',
        sessionId: 'raw-agent-session-secret',
        sessionRef: 'session-diagnostic-ref-1',
        sessionCompatibilityFingerprint: 'a'.repeat(64),
        profilePromptCompilerVersion: 1,
        runtimeProvenance: {
          source: 'bundled',
          sdkVersion: '0.3.211',
          claudeCodeVersion: '2.1.211',
        },
        nativeSchedulingPolicy: {
          enforced: true,
          deniedToolCount: 5,
          loopSkillDisabled: true,
          sdkSkillOverride: 'off',
          preToolUseGuard: true,
        },
      },
      capabilities: [
        {
          name: 'browser',
          label: 'Browser',
          state: 'failed',
          available: false,
          reason: 'CDP token=abcdef',
          updatedAt: new Date('2026-07-15T10:54:20+08:00').getTime(),
        },
        {
          name: 'android',
          label: 'Android',
          state: 'unavailable',
          available: false,
          reason: '未连接用户真机',
          updatedAt: 0,
        },
      ],
      messages,
      backendState: 'streaming',
      permissionMode: 'categorized',
      scope: { kind: 'browser', instanceId: 'tab-1' },
      browser: {
        tabId: 'tab-1',
        url: 'https://www.zhihu.com/signin?token=abc',
        title: '知乎 - 登录',
        profile: 'zhihu',
        viewState: { viewMode: 'desktop', zoomMode: 'fit', zoomFactor: 1 },
      },
      browserRuntime: {
        requestedTabId: 'tab-1',
        visibleTabId: 'tab-1',
        visibleUrl: 'https://www.zhihu.com/signin?token=abc',
        visibleTitle: '知乎 - 登录',
        profileId: 'zhihu',
        viewState: { viewMode: 'desktop', zoomMode: 'fit', zoomFactor: 1 },
        popup: null,
        playwrightTabId: 'hidden-tab',
        playwrightUrl: 'https://www.baidu.com',
        playwrightTitle: '百度一下',
        bindingStatus: 'tab_mismatch',
        layout: null,
        engineVersions: {
          electron: '43.1.1',
          chromium: '150.0.7871.114',
          node: '24.18.0',
        },
        recentUrls: [
          'https://www.zhihu.com/signin',
          'https://www.zhihu.com/',
          'https://www.zhihu.com/signin?next=%2F',
        ],
        lastClaim: {
          status: 'failed',
          timestamp: new Date('2026-07-15T10:54:30+08:00').getTime(),
          expectedUrl: 'https://www.zhihu.com/signin',
          errorMessage: 'target mismatch',
        },
        fitWidth: {
          trigger: 'did-finish-load',
          status: 'rejected',
          timestamp: new Date('2026-07-15T10:54:31+08:00').getTime(),
          documentGeneration: 2,
          paneWidth: 633,
          viewBounds: { x: 413, y: 120, width: 633, height: 728 },
          contentWidth: 2110,
          rawFactor: 0.3,
          appliedFactor: 1,
          actualZoomFactor: 1,
          rejectionReason: 'auto-fit-too-small',
          samples: [
            { offsetMs: 0, viewportWidth: 633, rootWidth: 2110, bodyWidth: 633 },
            { offsetMs: 250, viewportWidth: 633, rootWidth: 2110, bodyWidth: 633 },
            { offsetMs: 750, viewportWidth: 633, rootWidth: 2110, bodyWidth: 633 },
          ],
        },
        session: {
          partition: 'persist:cclink-studio-profile-zhihu',
          persistent: true,
          cookieStoreFlushed: true,
          cookieCount: 2,
          persistentCookieCount: 2,
          expiredCookieCount: 0,
          likelyAuthCookies: [],
          cookieNames: ['captcha_session_v2', '_zap'],
          recentCookieChanges: [
            {
              name: 'z_c0',
              domain: '.zhihu.com',
              path: '/',
              secure: true,
              httpOnly: true,
              session: false,
              expiresAt: new Date('2026-08-15T10:54:20+08:00').getTime(),
              likelyAuth: true,
              timestamp: new Date('2026-07-15T10:54:20+08:00').getTime(),
              removed: true,
              cause: 'explicit',
            },
          ],
        },
        page: null,
      },
      pageDiagnostics: {
        tabId: 'tab-1',
        url: 'https://www.zhihu.com/signin?access_token=abcdef',
        title: '知乎 - 登录',
        consoleErrors: [
          {
            type: 'error',
            text: 'login failed for 13812345678',
            timestamp: new Date('2026-07-15T10:54:11+08:00').getTime(),
          },
        ],
        networkIssues: [
          {
            method: 'GET',
            url: 'https://www.zhihu.com/api/login?token=abcdef',
            status: 403,
            resourceType: 'xhr',
            timestamp: new Date('2026-07-15T10:54:12+08:00').getTime(),
          },
        ],
        suspectedChallenges: ['auth_required', 'captcha_or_bot_check'],
        pageTextSample: '请输入验证码，联系 agent@example.com',
      },
      browserTask: {
        id: 'task-1',
        tabId: 'tab-1',
        goal: '登录知乎',
        correlation: {
          workspaceKey: null,
          conversationId: 'conv-1',
          agentRunId: 'run-1',
          agentSessionRef: 'session-diagnostic-ref-1',
          profileId: 'zhihu',
        },
        status: 'failed',
        startedAt: 1,
        endedAt: 2,
        failureReason: 'selector_missing',
        errorMessage: 'password=super-secret',
        downloadIds: ['download-1'],
      },
      browserActionLogs: [
        {
          id: 'log-1',
          taskRunId: 'task-1',
          tabId: 'tab-1',
          action: 'fill',
          paramsSummary: '{"value":"password=super-secret"}',
          status: 'failed',
          startedAt: new Date('2026-07-15T10:54:05+08:00').getTime(),
          endedAt: new Date('2026-07-15T10:54:10+08:00').getTime(),
          failureReason: 'selector_missing',
          errorMessage: 'token=abcdef',
        },
      ],
      browserDownloads: [],
      pendingConfirmationCount: 0,
    })

    expect(markdown).toContain('# CCLink Studio 诊断日志')
    expect(markdown).toContain('## 关联链')
    expect(markdown).toContain('- 状态：matched')
    expect(markdown).toContain(
      'Agent session：UI/Main=一致 · ref=session-diagnostic-ref-1 · task=session-diagnostic-ref-1',
    )
    expect(markdown).toContain('[taskRunId=task-1] fill')
    expect(markdown).toContain('browser_action_fail')
    expect(markdown).toContain('[图片附件: 1; image/png:3]')
    expect(markdown).toContain('https://www.zhihu.com/signin?token=[redacted]')
    expect(markdown).toContain('疑似挑战：auth_required, captcha_or_bot_check')
    expect(markdown).toContain('绑定状态：tab_mismatch')
    expect(markdown).toContain('浏览器内核：Electron 43.1.1 / Chromium 150.0.7871.114')
    expect(markdown).toContain('Raw/Applied/Actual：0.3 / 1 / 1')
    expect(markdown).toContain('拒绝原因：auto-fit-too-small')
    expect(markdown).toContain('+750ms viewport=633 root=2110 body=633')
    expect(markdown).toContain('Session 兼容指纹：aaaaaaaaaaaa...')
    expect(markdown).toContain('角色 Prompt 编译器：1')
    expect(markdown).toContain('Claude 运行时来源：bundled')
    expect(markdown).toContain('Agent SDK 版本：0.3.211')
    expect(markdown).toContain('Claude Code 版本：2.1.211')
    expect(markdown).toContain('可视 URL：https://www.zhihu.com/signin?token=[redacted]')
    expect(markdown).toContain('自动化 URL：https://www.baidu.com/')
    expect(markdown).toContain('Partition：persist:cclink-studio-profile-zhihu')
    expect(markdown).toContain('z_c0 · removed · cause=explicit')
    expect(markdown).toContain('认证态已被清除或撤销')
    expect(markdown).toContain('最近 Claim：failed')
    expect(markdown).toContain('主进程 busy：true')
    expect(markdown).toContain('后端 Session：已存在')
    expect(markdown).toContain('## 能力状态')
    expect(markdown).toContain('Browser (browser)：failed · 原因：CDP token=[redacted:6 chars]')
    expect(markdown).toContain('Android (android)：unavailable · 原因：未连接用户真机')
    expect(markdown).toContain('https://www.zhihu.com/signin?next=%2F')
    expect(markdown).toContain('138****5678')
    expect(markdown).toContain('ag***@example.com')
    expect(markdown).not.toContain('super-secret')
    expect(markdown).not.toContain('abcdef')
    expect(markdown).toContain('原生调度策略：enforced · deny=5 · loop=off')
    expect(markdown).not.toContain('13812345678')
    expect(markdown).not.toContain('raw-agent-session-secret')
  })

  it('reports correlation mismatches without exposing the raw session', () => {
    const input = minimalReportInput({ kind: 'browser', instanceId: 'tab-current' })
    input.workspaceRef = { kind: 'local', path: '/workspace-current' }
    input.conversation = {
      id: 'conversation-current',
      title: 'diagnostic correlation',
      surface: 'assistant-panel',
      runtime: { location: 'local', transport: 'local', backend: 'cclink-studio-agent' },
      configuration: {
        schemaVersion: 1,
        roleRef: { roleId: 'default-assistant', version: 1 },
        revision: 1,
        updatedAt: 1,
      },
      configurationEvents: [],
      lastRunConfigurationReceipt: null,
      messages: [],
      input: '',
      loading: true,
      backendState: 'streaming',
      runStatus: 'running',
      activeRunId: 'run-current',
      lastRunEventAt: 1,
      lastRunTerminalReason: null,
      sessionId: 'raw-session-current',
      streamingMessageId: null,
      lastCost: null,
      contextUsage: null,
      contextCompaction: {
        status: 'idle',
        trigger: null,
        preTokens: null,
        postTokens: null,
        error: null,
        updatedAt: null,
      },
      scope: { kind: 'browser', instanceId: 'tab-current' },
      mountedResources: [],
      mountedSkills: [],
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
    }
    input.agentRuntime = {
      connected: true,
      busy: true,
      ready: true,
      runId: 'run-current',
      sessionId: 'raw-session-current',
      sessionRef: 'session-current-ref',
    }
    input.browser = {
      tabId: 'tab-current',
      url: 'https://example.com',
      title: 'Example',
      profile: 'profile-current',
      viewState: null,
    }
    input.browserRuntime = {
      requestedTabId: 'tab-current',
      visibleTabId: 'tab-current',
      visibleUrl: 'https://example.com',
      visibleTitle: 'Example',
      profileId: 'profile-current',
      viewState: null,
      popup: null,
      playwrightTabId: 'tab-current',
      playwrightUrl: 'https://example.com',
      playwrightTitle: 'Example',
      bindingStatus: 'matched',
      layout: null,
      recentUrls: [],
      lastClaim: null,
      fitWidth: null,
      session: null,
      page: null,
    }
    input.browserTask = {
      id: 'task-other',
      tabId: 'tab-other',
      goal: 'other operation',
      correlation: {
        workspaceKey: '/workspace-other',
        conversationId: 'conversation-other',
        agentRunId: 'run-other',
        agentSessionRef: 'session-other-ref',
        profileId: 'profile-other',
      },
      status: 'running',
      startedAt: 1,
      downloadIds: [],
    }

    const markdown = buildAgentDiagnosticMarkdown(input)
    expect(markdown).toContain('- 状态：mismatch')
    expect(markdown).toContain(
      '- 错配字段：workspace, conversation, tab, profile, agent-run, agent-session',
    )
    expect(markdown).not.toContain('raw-session-current')
    expect(markdown).not.toContain('raw-session-other')
  })

  it('selects only the current conversation task and falls back to legacy tasks', () => {
    const task = (
      id: string,
      startedAt: number,
      correlation?: BrowserTaskRun['correlation'],
    ): BrowserTaskRun => ({
      id,
      tabId: 'tab-shared',
      goal: id,
      correlation,
      status: 'completed',
      startedAt,
      endedAt: startedAt + 1,
      downloadIds: [],
    })
    const legacy = task('legacy', 10)
    const otherConversation = task('other', 30, {
      workspaceKey: '/workspace-a',
      conversationId: 'conversation-b',
      agentRunId: 'run-b',
      agentSessionRef: null,
      profileId: null,
    })
    const currentConversation = task('current', 20, {
      workspaceKey: '/workspace-a',
      conversationId: 'conversation-a',
      agentRunId: 'run-a',
      agentSessionRef: null,
      profileId: null,
    })

    expect(
      selectDiagnosticBrowserTask({
        tasks: [legacy, otherConversation, currentConversation],
        tabId: 'tab-shared',
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
      })?.id,
    ).toBe('current')
    expect(
      selectDiagnosticBrowserTask({
        tasks: [legacy, otherConversation],
        tabId: 'tab-shared',
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
      })?.id,
    ).toBe('legacy')
    expect(
      selectDiagnosticBrowserTask({
        tasks: [legacy, otherConversation, currentConversation],
        tabId: null,
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
      })?.id,
    ).toBe('current')
    expect(
      selectDiagnosticBrowserTask({
        tasks: [legacy, otherConversation],
        tabId: null,
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
      }),
    ).toBeNull()
  })

  it('formats non-instance scopes without assuming an instance id', () => {
    expect(buildAgentDiagnosticMarkdown(minimalReportInput({ kind: 'editor' }))).toContain(
      '- Scope：editor',
    )
    expect(buildAgentDiagnosticMarkdown(minimalReportInput({ kind: 'android' }))).toContain(
      '- Scope：android',
    )
  })
})
