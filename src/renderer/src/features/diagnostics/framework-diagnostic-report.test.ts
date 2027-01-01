import { persistWorkspaceSectionNow } from '../../utils/workspace-state'
import { markConversationDelta } from '../agent-conversations/conversation-save-batches'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import {
  useCclinkStore,
  useFsStore,
  useOpenProjectsStore,
  useTabStore,
  useUpdateStore,
  useWorkspaceStore,
} from '../../stores'
import {
  recordRendererDiagnosticLog,
  resetRendererDiagnosticsForTest,
} from './renderer-diagnostic-log'
import { collectFrameworkDiagnosticReport } from './framework-diagnostic-report'
import { recordConversationNavigation } from './conversation-context-diagnostics'
import { createAgentConversationState } from '../agent-conversations/conversation-state'

describe('collectFrameworkDiagnosticReport', () => {
  beforeEach(() => {
    resetRendererDiagnosticsForTest()
    vi.stubGlobal('navigator', {
      userAgent: 'CCLink Framework Test',
      platform: 'darwin',
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/Users/alice/project') })
    useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
    useCclinkStore.setState(useCclinkStore.getInitialState(), true)
    useFsStore.setState({
      workspacePath: '/Users/alice/project',
      loading: false,
      picking: false,
      switchingPath: null,
      error: '打开项目失败: EACCES',
      operationError: null,
      tree: [],
      expandedPaths: [],
      recentWorkspacePaths: ['/Users/alice/project'],
    })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useUpdateStore.setState(useUpdateStore.getInitialState(), true)
  })

  it('includes cumulative save counters and rejection categories without chat data in copied framework logs', async () => {
    const setSection = vi
      .fn()
      .mockResolvedValue({ success: false, rejectionReason: 'structure', error: 'private-error' })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
    const chat = createAgentConversationState('private-chat')
    chat.title = 'private-title'
    const message = { ...chat.messages[0]!, id: 'same', rawText: 'private-body' }
    chat.messages = [message, message]
    markConversationDelta(chat, chat.messages, () => [message])
    const value = {
      conversations: { [chat.id]: chat },
      conversationOrder: [chat.id],
      activeConversationId: chat.id,
    }
    await expect(
      persistWorkspaceSectionNow('agentConversations', value, '/private-path'),
    ).rejects.toThrow('private-error')
    expect(setSection).toHaveBeenCalledOnce()
    const bytes = Buffer.byteLength(JSON.stringify(setSection.mock.calls[0]![2]))
    const report = await collectFrameworkDiagnosticReport()
    expect(report).toContain(`[会话保存] 本窗口累计 1 批，1 次传输，${bytes} 字节`)
    expect(report).toContain('全量会话原因及次数 duplicate-id × 1')
    expect(report).toContain('拒收原因及次数 structure × 1')
    expect(report).not.toMatch(/private-(chat|title|body|error|path)/)
  })

  it('includes account diagnostics when a file preview is in front and the browser is in the background', async () => {
    useTabStore.setState({
      activeTabId: 'file',
      tabs: [
        { id: 'file', type: 'file-preview' },
        {
          id: 'page',
          type: 'browser',
          webResourceRef: { accountId: 'private-account' },
          browserProfile: 'private-profile',
        },
        { id: 'ordinary', type: 'browser' },
      ] as never,
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        diagnostics: {
          getBrowserLoginTrace: async () => ['- 此前运行最近 1 条', '- 导出时 · 匹配=true'],
        },
      },
    })
    const report = await collectFrameworkDiagnosticReport()
    expect(report).toContain('当前没有活跃浏览器页面')
    expect(report).toContain('## 网站账号登录环境')
    expect(report).toContain('工作台浏览器标签 2 个，账号标签 1 个，其中缺少环境绑定 0 个')
    expect(report).toContain('此前运行最近 1 条')
    expect(report).toContain('导出时 · 匹配=true')
    expect(report).not.toContain('private-')
  })

  it('collects framework state and filters Agent runtime logs', async () => {
    useOpenProjectsStore.setState({
      openProjectPaths: ['/Users/alice/project'],
      openRemoteWorkspaceRefs: [
        remoteWorkspaceRef({
          endpointId: 'agent-1',
          workspaceId: 'workspace-1',
          path: '/srv/project',
        }),
      ],
    })
    useCclinkStore.setState({ realtime: { state: 'online' } })
    vi.stubGlobal('window', {
      cclinkStudio: {
        workspaceState: {
          diagnostics: vi.fn().mockResolvedValue({
            userDataPath: '/Users/alice/Library/Application Support/CCLink',
            stateFilePath: '/Users/alice/workspace-state.json',
            backupFilePath: '/Users/alice/workspace-state.backup.json',
            workspaceCount: 2,
            fileVersion: 1,
            userData: { fixedUserDataPath: '/Users/alice/cclink-user-data' },
            recoveryTrace: {
              filePath: '/Users/alice/agent-recovery.json',
              retainedEntries: 1,
              droppedCount: 0,
              entries: [],
            },
          }),
        },
        diagnostics: {
          probeCodex: vi.fn().mockResolvedValue({
            checkedAt: '2026-11-10T10:00:00.000Z',
            state: 'not-logged-in',
            stage: 'account',
            code: 'CODEX_AUTH_REQUIRED',
            message: '请完成本机文件登录',
            executable: '/Users/alice/Applications/Codex.app/codex',
            searchedPaths: ['/Users/alice/bin/codex'],
            platform: 'darwin',
            arch: 'arm64',
            auth: 'missing',
            exitCode: null,
            signal: null,
          }),
          getMainLogSnapshot: vi.fn().mockResolvedValue({
            codexHost: ['CodexHost #1 · state=online · reconnectAttempts=2'],
            capturedAt: '2026-08-11T10:00:00.000Z',
            entries: [
              {
                timestamp: '2026-08-11T09:58:00.000Z',
                level: 'error',
                source: 'main',
                message: '[WorkspaceStateService] project open failed',
              },
              {
                timestamp: '2026-08-11T09:59:00.000Z',
                level: 'error',
                source: 'main',
                message: '[ClaudeCodeBackend] agent-private-log',
              },
            ],
            droppedCount: 0,
          }),
        },
        credentials: {
          getStatus: vi.fn().mockResolvedValue({
            status: 'ready',
            filePath: '/Users/alice/credentials.json',
            configuredCount: 1,
            legacyEncryptedFiles: [],
          }),
        },
        scheduledTasks: {
          getRuntimeStatus: vi.fn().mockResolvedValue({
            state: 'ready',
            startedAt: 1,
            timerDueAt: null,
            queuedCount: 0,
            runningRunId: null,
            enabledCount: 0,
            systemScheduler: 'none',
          }),
        },
        android: {
          getDiagnostics: vi.fn().mockResolvedValue({
            adbPath: null,
            adbPathError: '未找到 adb 二进制。',
            searchedPaths: ['/Users/alice/Library/Android/sdk/platform-tools/adb', 'PATH'],
            serverReachable: false,
            serverError: 'connect ECONNREFUSED 127.0.0.1:5037',
            devices: [],
            boundSerial: null,
            activeSerial: null,
            activeSource: null,
          }),
        },
        agent: {
          getCapabilities: vi.fn().mockResolvedValue([]),
        },
      },
    })
    recordRendererDiagnosticLog('error', ['[FsStore] 打开所选项目失败: EACCES'])
    recordRendererDiagnosticLog('error', ['[AgentBridge] agent-renderer-private-log'])
    const workspace = localWorkspaceRef('/workspace/private-project-label')
    const target = createAgentConversationState('row-2', { input: 'private-draft' })
    target.title = 'private-title'
    recordConversationNavigation('row-click', workspace, target.id, target, 'row-1')
    recordConversationNavigation('selection-result', workspace, target.id, target, target.id)
    recordConversationNavigation('panel-fallback', workspace, target.id, target, 'row-1')

    const report = await collectFrameworkDiagnosticReport()

    expect(report).toContain('CodexHost #1 · state=online · reconnectAttempts=2')
    expect(report).toContain('## 本机 Codex 启动诊断')
    expect(report).toContain('未登录 ChatGPT')
    expect(report).toContain('CODEX_AUTH_REQUIRED')
    expect(report).toContain('~/Applications/Codex.app/codex')
    expect(report).toContain('# CCLink Studio 框架诊断日志')
    expect(report).toContain('## Android 真机连接')
    expect(report).toContain('结论：本机未找到 adb')
    expect(report).toContain('~/Library/Android/sdk/platform-tools/adb')
    expect(report).toContain('打开项目失败: EACCES')
    expect(report).toContain('[WorkspaceStateService] project open failed')
    expect(report).toContain('[FsStore] 打开所选项目失败: EACCES')
    expect(report).toContain(
      '[ConversationNavigation] row-click {"targetId":"row-2","activeId":"row-1","workspaceKind":"local","targetBinding":"unbound","matchesWorkspace":false',
    )
    expect(report).toContain('selection-result {"targetId":"row-2","activeId":"row-2"')
    expect(report).toContain('panel-fallback {"targetId":"row-2","activeId":"row-1"')
    expect(report).not.toMatch(/private-draft|private-title|private-project-label/)
    expect(report).toContain('Agent 会话恢复轨迹：已从框架报告排除')
    expect(report).toContain('已打开项目：本地=1 远程=1')
    expect(report).toContain('项目条中已打开远程工作区：1')
    expect(report).toContain('实时连接服务于仍然打开的远程项目')
    expect(report.match(/## 上下文操作/g)).toHaveLength(1)
    expect(report).not.toContain('agent-private-log')
    expect(report).not.toContain('agent-renderer-private-log')
    expect(report).not.toContain('agent-recovery.json')
    expect(report).not.toContain('/Users/alice')
  })

  it('keeps the remaining report when IPC diagnostic sources fail', async () => {
    useUpdateStore.setState({
      snapshot: {
        ...useUpdateStore.getState().snapshot,
        error: { code: 'verification_failed', userMessage: '缓存记录读取未完成', retryable: true },
      },
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        workspaceState: {
          diagnostics: vi.fn().mockRejectedValue(new Error('workspace unavailable')),
        },
        diagnostics: {
          getMainLogSnapshot: vi.fn().mockRejectedValue(new Error('main unavailable')),
        },
        credentials: {
          getStatus: vi.fn().mockRejectedValue(new Error('credentials unavailable')),
        },
        scheduledTasks: {
          getRuntimeStatus: vi.fn().mockRejectedValue(new Error('scheduler unavailable')),
        },
      },
    })

    const report = await collectFrameworkDiagnosticReport()

    expect(report).toContain('## 当前工作台运行状态')
    expect(report).toContain('- 采集失败：workspace unavailable')
    expect(report).toContain('- 采集失败：main unavailable')
    expect(report).toContain('- 采集失败：credentials unavailable')
    expect(report).toContain('- 采集失败：scheduler unavailable')
    expect(report).toContain('"code":"verification_failed"')
    expect(report).toContain('"retryable":true')
    expect(report).toContain('缓存记录读取未完成')
    expect(report).not.toContain('[object Object]')
  })

  it('includes bounded diagnostics for the active browser page', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-tab',
          type: 'browser',
          title: '登录',
          icon: '🌐',
          workspaceRef: localWorkspaceRef('/Users/alice/project'),
        },
      ],
      activeTabId: 'browser-tab',
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        workspaceState: {
          diagnostics: vi.fn().mockRejectedValue(new Error('workspace unavailable')),
        },
        diagnostics: {
          getMainLogSnapshot: vi.fn().mockRejectedValue(new Error('main unavailable')),
        },
        credentials: {
          getStatus: vi.fn().mockRejectedValue(new Error('credentials unavailable')),
        },
        scheduledTasks: {
          getRuntimeStatus: vi.fn().mockRejectedValue(new Error('scheduler unavailable')),
        },
        browser: {
          getRuntimeDiagnostics: vi.fn().mockResolvedValue({
            requestedTabId: 'browser-tab',
            visibleTabId: 'browser-tab',
            visibleUrl: 'https://register.ccopyright.com.cn/login.html?token=secret',
            visibleTitle: '登录',
            automationConnection: {
              mode: 'on-demand',
              pageCount: 1,
              lastReconnectError: 'never-export-error-detail',
              view: {
                grant: 4,
                source: 'task',
                state: 'attached',
                generation: 7,
                readyMs: 42,
                reconnects: 1,
                debuggerListeners: 2,
              },
            },
            profileId: 'profile-secret',
            viewState: { viewMode: 'desktop', zoomMode: 'fit', zoomFactor: 1 },
            popup: null,
            playwrightTabId: 'browser-tab',
            playwrightUrl: 'https://register.ccopyright.com.cn/login.html',
            playwrightTitle: '登录',
            bindingStatus: 'matched',
            recentUrls: ['https://register.ccopyright.com.cn/login.html'],
            lastClaim: {
              status: 'succeeded',
              timestamp: 1_786_750_000_000,
              expectedUrl: 'https://register.ccopyright.com.cn/login.html',
            },
            session: null,
            page: {
              tabId: 'browser-tab',
              url: 'https://register.ccopyright.com.cn/login.html',
              title: '登录',
              consoleErrors: [
                {
                  type: 'error',
                  text: 'ReferenceError: getUrlRequest is not defined',
                  timestamp: 1_786_750_001_000,
                },
              ],
              networkIssues: [
                {
                  method: 'GET',
                  url: 'https://static.ccopyright.com.cn/js/common.js?token=secret',
                  status: 502,
                  resourceType: 'script',
                  timestamp: 1_786_750_000_500,
                },
              ],
              suspectedChallenges: [],
              pageTextSample: 'private page contents must not be exported',
            },
          }),
        },
      },
    })

    const report = await collectFrameworkDiagnosticReport()

    expect(report).toContain('## 当前浏览器页面')
    expect(report).toContain('页面绑定：matched')
    expect(report).toContain('本页授权 #4')
    expect(report).toContain('就绪 42 ms')
    expect(report).not.toContain('never-export-error-detail')
    expect(report).toContain('ReferenceError: getUrlRequest is not defined')
    expect(report).toContain('GET · status:502 · https://static.ccopyright.com.cn/js/common.js')
    expect(report).not.toContain('token=secret')
    expect(report).not.toContain('profile-secret')
    expect(report).not.toContain('private page contents')
  })

  it('includes the complete correlated capability response for an active remote workspace', async () => {
    const ref = remoteWorkspaceRef({
      endpointId: 'agent-1',
      workspaceId: 'ws-canonical',
      path: '/srv/project',
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    vi.stubGlobal('window', {
      cclinkStudio: {
        workspaceState: {
          diagnostics: vi.fn().mockRejectedValue(new Error('workspace unavailable')),
        },
        diagnostics: {
          getMainLogSnapshot: vi.fn().mockRejectedValue(new Error('main unavailable')),
        },
        credentials: {
          getStatus: vi.fn().mockRejectedValue(new Error('credentials unavailable')),
        },
        scheduledTasks: {
          getRuntimeStatus: vi.fn().mockRejectedValue(new Error('scheduler unavailable')),
        },
        remote: {
          diagnose: vi.fn().mockResolvedValue({
            ref,
            generatedAt: 1,
            checks: [],
            recentErrors: [],
            status: {
              ref,
              state: 'online',
              endpointName: 'supermicro',
              agentVersion: '0.8.41',
              protocolVersion: '2',
              compatibility: 'compatible',
              workspacePath: ref.path,
              capabilities: {
                file: {
                  tree: true,
                  read: true,
                  write: false,
                  create: false,
                  rename: false,
                  delete: false,
                },
                shell: { pty: false },
                agent: { session: true, stream: true },
              },
              capabilityProbe: {
                state: 'unknown',
                stale: false,
                response: {
                  cc_type: 'capability_probe_response',
                  v: 2,
                  min_v: 2,
                  request_id: 'probe-request',
                  trace_id: 'probe-trace',
                  sender: {
                    kind: 'agent',
                    version: '0.8.41',
                    capabilities: ['file_tree', 'stream_json_input', 'runtime_select'],
                  },
                  payload_truncated: true,
                },
              },
            },
          }),
        },
      },
    })

    const report = await collectFrameworkDiagnosticReport()

    expect(report).toContain('## 当前远程能力探测')
    expect(report).toContain('"cc_type": "capability_probe_response"')
    expect(report).toContain('"request_id": "probe-request"')
    expect(report).toContain('"trace_id": "probe-trace"')
    expect(report).toContain('"stream_json_input"')
    expect(report).toContain('"payload_truncated": true')
  })

  it('still produces a report when a background service never answers', async () => {
    vi.useFakeTimers()
    try {
      const never = () => new Promise<never>(() => {})
      vi.stubGlobal('window', {
        cclinkStudio: {
          workspaceState: { diagnostics: vi.fn(never) },
          credentials: { getStatus: vi.fn(never) },
          scheduledTasks: { getRuntimeStatus: vi.fn(never) },
          diagnostics: {
            getMainLogSnapshot: vi.fn(never),
            probeCodex: vi.fn(never),
            getRuntimeLag: vi.fn().mockResolvedValue({
              current: {
                startedAt: '2026-12-11T14:21:46.000Z',
                appVersion: 'test',
                pid: 2,
                droppedWindows: 0,
                slowCalls: [],
                profiles: [
                  {
                    at: '2026-12-11T14:22:00.000Z',
                    trigger: '主循环 p99=300ms',
                    durationMs: 8000,
                    idlePercent: 40,
                    top: [
                      {
                        name: 'GitWorkspaceService.getSnapshot index.js:10:5',
                        selfMs: 900,
                        percent: 11.2,
                      },
                    ],
                  },
                ],
                totals: { invokes: [], sends: [], scripts: [] },
                windows: [
                  {
                    start: 1_800_000_000_000,
                    durationMs: 10_000,
                    loopDelay: { p50: 10, p99: 300, max: 800 },
                    cpu: { main: 90, renderer: 20, gpu: 5, other: 3 },
                    mainHeapMb: 200,
                    loadAvg1m: 3,
                    invokeCount: 0,
                    invokeSyncMs: 0,
                    invokes: [],
                    sendCount: 10,
                    sends: [{ channel: 'agent:stream', count: 10 }],
                    agentStreamEvents: 10,
                    renderer: null,
                  },
                ],
              },
              previous: null,
            }),
            getSwitchTrace: vi.fn().mockResolvedValue({
              current: {
                startedAt: '2026-12-11T14:21:46.000Z',
                appVersion: 'test',
                pid: 2,
                entries: [],
                droppedCount: 0,
                mainStall: null,
              },
              previousRuns: [
                {
                  startedAt: '2026-12-10T23:27:35.000Z',
                  appVersion: 'test',
                  pid: 1,
                  droppedCount: 0,
                  mainStall: null,
                  entries: [
                    {
                      at: '2026-12-11T14:08:30.000Z',
                      source: 'renderer',
                      switchId: 's1',
                      stage: '恢复 Agent 会话',
                      phase: 'begin',
                    },
                  ],
                },
              ],
            }),
          },
        },
      })
      const pending = collectFrameworkDiagnosticReport()
      await vi.advanceTimersByTimeAsync(8_000)
      const report = await pending
      expect(report).toContain('超过 8 秒未返回')
      expect(report).toContain('## 项目切换与卡顿记录')
      expect(report).toContain('未完成的切换步骤：恢复 Agent 会话')
      expect(report).toContain('## 运行期卡顿采样')
      expect(report).toContain('卡顿窗口（主循环 p99≥100ms 或界面阻塞≥200ms）：1')
      expect(report).toContain('GitWorkspaceService.getSnapshot index.js:10:5')
    } finally {
      vi.useRealTimers()
    }
  })
})
