import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as toolbar from '../../features/agent-composer/AgentComposerToolbar'
import * as floating from '../common/FloatingSurface'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import {
  AgentPanelView,
  NoticePermissionArea,
  agentPanelMessageRevision,
  isAgentComposerCandidateSelectionKey,
  resolveAgentComposerKeyDecision,
  type AgentPanelActivityModel,
  type AgentPanelViewModel,
} from './agent-panel-view'

beforeAll(() => {
  vi.stubGlobal('React', React)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('AgentPanelView product contract', () => {
  it.each(['idle', 'messages', 'running', 'error', 'permission'] as const)(
    'renders identical %s content in either position',
    (scenario) => {
      for (const runtime of ['local', 'remote'] as const) {
        const view = model(runtime, scenario)
        const side = renderToStaticMarkup(<AgentPanelView model={view} />)
        view.variant = 'center'
        const center = renderToStaticMarkup(<AgentPanelView model={view} />)
        expect(
          center
            .replace('agent-panel-center', 'agent-panel-side')
            .replace('data-agent-panel-variant="center"', 'data-agent-panel-variant="side"'),
        ).toBe(side)
      }
    },
  )
  it('shows the end of long reminder approvals as scrollable plain text alongside the task ID', () => {
    const view = model('local', 'permission')
    view.permissions[0].rows = [
      { label: '关联任务 ID', value: 'weekly-2' },
      {
        label: '提醒内容',
        value: 'x'.repeat(14000) + '\n| water | 每天 04:00 | <喝水> |',
        monospace: true,
      },
    ]
    const html = renderToStaticMarkup(<AgentPanelView model={view} />)
    expect(html).toContain('weekly-2')
    expect(html).toContain('white-space:pre-wrap')
    expect(html).toContain('overflow:auto')
    expect(html).toContain('| water | 每天 04:00 | &lt;喝水&gt; |')
    expect(html).toContain('>允许</button>')
  })

  it.each([
    { status: undefined, expected: '提交回答', hint: '请先完成：市场范围' },
    { status: 'expired' as const, expected: '提交答案并继续', hint: '原问题等待已超时' },
    { status: 'resolved' as const, expected: '已提交为新一轮消息', hint: '' },
    { status: 'cancelled' as const, expected: '问题已结束', hint: '该问题已取消' },
    { status: 'ended' as const, expected: '问题已结束', hint: '该问题已结束' },
  ])('解释问答卡的 $status 状态和下一步', ({ status, expected, hint }) => {
    const viewModel = model('remote', 'messages')
    viewModel.timeline = [
      {
        kind: 'question',
        id: 'question-1',
        question: {
          id: 'question-1',
          title: 'Agent 需要你的选择',
          maxAnswerLength: 4096,
          status,
          resolution: status === 'resolved' ? 'new_turn' : undefined,
          questions: [
            {
              id: 'market',
              header: '市场范围',
              question: '哪个市场？',
              options: [{ label: 'A股' }],
            },
          ],
          onSubmit: vi.fn(),
        },
      },
    ]
    const html = renderToStaticMarkup(<AgentPanelView model={viewModel} />)
    expect(html).toContain(expected)
    expect(html).toContain(hint)
    expect(html).toContain('aria-label="市场范围"')
    if (status === 'resolved' || status === 'cancelled' || status === 'ended') {
      expect(html).toContain('<select disabled=""')
      expect(html).not.toContain('请先完成')
    } else {
      expect(html).not.toContain('<select disabled=""')
    }
  })

  it('shows compaction cause, expandable raw error and an explicit recovery action', () => {
    const viewModel = model('local', 'error')
    viewModel.notices = [
      {
        id: 'compaction',
        tone: 'error',
        title: '上下文压缩失败',
        detail: '模型服务拒绝了压缩请求，旧会话已保留。',
        diagnostic: 'API Error: [1301] <untrusted>',
        actions: [{ id: 'recover', label: '保留旧会话，新建对话继续', onInvoke: vi.fn() }],
      },
    ]
    const html = renderToStaticMarkup(<AgentPanelView model={viewModel} />)
    expect(html).toContain('上下文压缩失败')
    expect(html).toContain('<summary>原始错误</summary>')
    expect(html).toContain('[1301] &lt;untrusted&gt;')
    expect(html).toContain('保留旧会话，新建对话继续</button>')
  })

  it('changes the timeline revision when a tool result changes inside the same message', () => {
    const message = {
      id: 'tool-message',
      role: 'assistant' as const,
      content: [
        {
          type: 'tool_result' as const,
          tool_use_id: 'tool-1',
          content: '运行中',
        },
      ],
      rawText: '',
      timestamp: 1,
      isStreaming: true,
    }
    const before = agentPanelMessageRevision(message)
    message.content[0].content = '已完成'

    expect(agentPanelMessageRevision(message)).not.toBe(before)
  })

  it('never submits an IME candidate confirmation and preserves Shift+Enter', () => {
    const base = {
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      keyCode: 13,
      handledBeforeSubmit: false,
      canSubmit: true,
    }
    expect(resolveAgentComposerKeyDecision({ ...base, isComposing: true })).toBe(
      'ignore-composition',
    )
    expect(resolveAgentComposerKeyDecision({ ...base, keyCode: 229 })).toBe('ignore-composition')
    expect(resolveAgentComposerKeyDecision(base)).toBe('submit')
    expect(resolveAgentComposerKeyDecision({ ...base, shiftKey: true })).toBe('none')
    expect(isAgentComposerCandidateSelectionKey({ key: 'Tab', shiftKey: true })).toBe(false)
    expect(isAgentComposerCandidateSelectionKey({ key: 'Tab', shiftKey: false })).toBe(true)
    expect(isAgentComposerCandidateSelectionKey({ key: 'Enter', shiftKey: true })).toBe(false)
  })

  it.each(['idle', 'messages', 'running', 'error', 'permission'] as const)(
    'preserves shared landmark and action order for %s side panels',
    (scenario) => {
      const local = renderToStaticMarkup(<AgentPanelView model={model('local', scenario)} />)
      const remote = renderToStaticMarkup(<AgentPanelView model={model('remote', scenario)} />)
      const landmarks = (html: string): string[] =>
        [...html.matchAll(/data-agent-landmark="([^"]+)"/gu)].map((match) => match[1])
      const actions = (html: string): string[] =>
        [...html.matchAll(/data-agent-action="([^"]+)"/gu)].map((match) => match[1])

      expect(landmarks(remote)).toEqual([
        'header',
        'notice-permission',
        'timeline',
        'composer',
        'action-bar',
      ])
      expect(landmarks(local)).toEqual(landmarks(remote))
      expect(actions(remote)).toEqual([
        'diagnostics',
        'addContext',
        'captureActiveTab',
        'runtime',
        'permissionMode',
        // 语音输入按钮固定在主操作（发送/停止）左侧，本地与远程一致。
        'voice-input',
        ...(scenario === 'running' ? ['stop'] : []),
        'send',
      ])
      expect(actions(local)).toEqual(actions(remote))
      for (const panel of [local, remote]) expect(panel).toContain('aria-label="对话消息"')
      expect(local.match(/class="agent-input"/gu)).toHaveLength(1)
      expect(remote.match(/class="agent-input"/gu)).toHaveLength(1)
      if (scenario === 'running') expect(remote).toContain('aria-label="停止等待"')
    },
  )

  it('allows changing next turn permissions while running and clears the hint on revert', () => {
    const view = model('local', 'running')
    Object.assign(view.composer.toolbar, {
      permissionMode: 'full',
      activePermissionMode: 'strict',
      onPermissionModeChange: vi.fn(),
    })
    const render = () => renderToStaticMarkup(<AgentPanelView model={view} />)
    const html = render()
    expect(html).toContain('本轮仍为「严格」，下一轮使用「完全访问」')
    expect(html).toContain('下轮 · ')
    expect(html).toContain('请停止当前运行')
    const waiting = model('local', 'permission')
    Object.assign(waiting.composer.toolbar, view.composer.toolbar)
    expect(renderToStaticMarkup(<AgentPanelView model={waiting} />)).toContain('当前请求仍需你确认')
    const button = html.match(/<button[^>]+data-agent-action="permissionMode"[^>]*>/)?.[0]
    expect(button).toBeDefined()
    expect(button).not.toContain('disabled')
    Object.assign(view.composer.toolbar, { permissionMode: 'strict' })
    expect(render()).not.toContain('本轮仍为')
    expect(render()).not.toContain('下轮 · ')
  })

  it('renders composer hints above the composer container so the input does not shift vertically', () => {
    const view = model('local', 'idle')
    view.composer.hint = '⌘↵ 改变方向，部分远端 AI 会停止本轮后继续并暂停队列'
    view.composer.subjectHints = {
      hint: '当前上下文：登录页',
      prompts: ['检查表单校验'],
      onPick: vi.fn(),
    }
    Object.assign(view.composer.toolbar, {
      permissionMode: 'full',
      activePermissionMode: 'strict',
      onPermissionModeChange: vi.fn(),
    })
    const html = renderToStaticMarkup(<AgentPanelView model={view} />)
    const composerIndex = html.indexOf('data-agent-landmark="composer"')
    expect(composerIndex).toBeGreaterThan(-1)
    for (const cls of [
      'class="agent-composer-queue-hint"',
      'class="agent-turn-permission"',
      'class="appdev-composer-hints"',
    ]) {
      const idx = html.indexOf(cls)
      expect(idx, cls).toBeGreaterThan(-1)
      expect(composerIndex, cls).toBeGreaterThan(idx)
    }

    const paused = model('local', 'idle')
    paused.composer.queue = {
      items: [],
      pauseReason: '已手动暂停队列',
      canEdit: true,
      onEdit: vi.fn(),
      onRemove: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
    }
    const pausedHtml = renderToStaticMarkup(<AgentPanelView model={paused} />)
    expect(pausedHtml.indexOf('data-agent-landmark="composer"')).toBeGreaterThan(
      pausedHtml.indexOf('class="agent-composer-queue-hint"'),
    )
    // Nothing renders after the action bar / .agent-composer-wrap inside .agent-conversation-main.
    const actionBarIndex = html.indexOf('data-agent-landmark="action-bar"')
    expect(actionBarIndex).toBeGreaterThan(composerIndex)
    expect(html.slice(actionBarIndex)).not.toContain('agent-composer-queue-hint')
    expect(html.slice(actionBarIndex)).not.toContain('<p ')
    expect(html.slice(actionBarIndex)).not.toContain('<p>')
  })

  it('retains the common toolbar when voice is disabled', () => {
    const view = model('local', 'idle')
    view.composer.voiceDisabled = true
    view.composer.maxLength = 1500
    const html = renderToStaticMarkup(<AgentPanelView model={view} />)
    expect(html).toMatch(/maxLength="1500"/i)
    expect(html).toContain('data-agent-action="send"')
    expect(html).not.toContain('data-agent-action="voice-input"')
    expect(html).toContain('data-agent-action="addContext"')
  })

  it.each(['local', 'remote'] as const)(
    'places the %s tab button between status and diagnostics when available',
    (runtime) => {
      const view = model(runtime, 'idle')
      view.header.openTab = vi.fn()
      view.header.status = { tone: 'working', label: '待审批', detail: '当前会话等待确认' }
      const html = renderToStaticMarkup(<AgentPanelView model={view} />)
      expect(html).toMatch(
        /role="status".*待审批.*data-agent-action="open-tab".*aria-label="在中间 Tab 打开".*data-agent-action="diagnostics"/s,
      )
      view.header.openTab = undefined
      expect(renderToStaticMarkup(<AgentPanelView model={view} />)).not.toContain(
        'data-agent-action="open-tab"',
      )
    },
  )

  it('gives a CodexHost side chat the same compact chrome as a local chat', () => {
    const view = model('remote', 'idle')
    view.composer.toolbar.onAddImages = vi.fn()
    const html = renderToStaticMarkup(<AgentPanelView model={view} />)
    expect(html).toContain('agent-chat-compact')
    expect(html).toContain('agent-input-top-slot')
    expect(html).not.toContain('agent-input-location')
    expect(html).toContain('data-agent-action="voice-input"')
    expect(html).not.toContain('<select')
  })

  it('shows a center chat title once and no context bar', () => {
    const view = { ...model('remote', 'idle'), variant: 'center' as const }
    view.header = { ...view.header, title: '远程会话标题' }
    const html = renderToStaticMarkup(<AgentPanelView model={view} />)
    expect(html.match(/>远程会话标题</g)).toHaveLength(1)
    expect(html).not.toContain('<select')
    expect(html).not.toContain('agent-context-bar')
    expect(html).toContain('agent-chat-compact')
    expect(html).toContain('agent-input-top-slot')
  })

  it('shows image upload progress and exposes a dedicated cancel action', () => {
    const uploadModel = model('remote', 'running')
    uploadModel.composer.uploadProgress = { label: '正在上传第 1/2 张图片', percent: 42 }
    uploadModel.composer.stopLabel = '取消图片上传'

    const html = renderToStaticMarkup(<AgentPanelView model={uploadModel} />)

    expect(html).toContain('正在上传第 1/2 张图片')
    expect(html).toContain('42%')
    expect(html).toContain('value="42"')
    expect(html).toContain('aria-label="取消图片上传"')
  })

  it('shows a temporary wait and keeps the pause action available', () => {
    const waiting = model('local', 'idle')
    waiting.composer.queue = {
      items: [{ id: 'q', content: 'next', pendingImages: [] }],
      waitReason: '等待重新连接，恢复后自动继续',
      canEdit: false,
      onEdit: vi.fn(),
      onRemove: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
    }
    const html = renderToStaticMarkup(<AgentPanelView model={waiting} />)
    expect(html).toContain('等待重新连接，恢复后自动继续')
    expect(html).toContain('暂停队列')
    expect(html).not.toContain('已暂停')
  })

  it('keeps stop available with an empty draft while exposing a separately disabled queue button', () => {
    const running = model('remote', 'running')
    running.composer.canSubmit = false
    running.composer.value = ''
    running.composer.submitLabel = '加入队列'
    const html = renderToStaticMarkup(<AgentPanelView model={running} />)
    expect(html).toContain('aria-label="停止等待"')
    expect(html).toContain('aria-label="加入队列"')
    expect(html).not.toContain('class="agent-composer-send-slot" aria-disabled')
    expect(html.match(/<button[^>]+data-agent-action="stop"[^>]*>/u)?.[0]).not.toContain('disabled')
    expect(html.match(/<button[^>]+data-agent-action="send"[^>]*>/u)?.[0]).toContain('disabled')
  })

  it('keeps controls and takeover instructions visible while browser actions start collapsed', () => {
    const view = model('local', 'messages')
    view.activities = [
      {
        id: 'browser-task:paused',
        title: '浏览器',
        status: '已暂停',
        tone: 'warning',
        detail: '请先登录',
        rows: [{ id: 'log:1', label: 'extract' }],
        actions: [{ id: 'cancel', label: '终止', onInvoke: vi.fn() }],
      },
    ]
    const html = renderToStaticMarkup(<AgentPanelView model={view} />)
    expect(html).toMatch(
      /<details><summary[^>]*>.*明细.*终止.*<\/summary>.*extract.*<\/details><p>请先登录<\/p>/,
    )
  })

  it('renders the activity card dismiss button only when onDismiss is provided and invokes it on click', () => {
    const onDismiss = vi.fn()
    const dismissableActivity: AgentPanelActivityModel = {
      id: 'browser-task:task-1',
      title: '下载报表',
      status: '已完成',
      tone: 'success',
      onDismiss,
      rows: [],
      actions: [],
    }
    const activeActivity: AgentPanelActivityModel = {
      id: 'browser-task:task-2',
      title: '正在填写表单',
      status: '运行中',
      tone: 'info',
      rows: [],
      actions: [],
    }

    const withDismiss = model('local', 'messages')
    withDismiss.activities = [dismissableActivity]
    const withDismissHtml = renderToStaticMarkup(<AgentPanelView model={withDismiss} />)
    expect(withDismissHtml).toContain('data-activity-dismiss=""')
    expect(withDismissHtml).toContain('>关闭</button>')

    const withoutDismiss = model('local', 'messages')
    withoutDismiss.activities = [activeActivity]
    const withoutDismissHtml = renderToStaticMarkup(<AgentPanelView model={withoutDismiss} />)
    expect(withoutDismissHtml).not.toContain('data-activity-dismiss')
    expect(withoutDismissHtml).not.toContain('>关闭</button>')

    const tree = NoticePermissionArea({
      notices: [],
      activities: [dismissableActivity],
      permissions: [],
    })
    const dismissButton = findElement(
      tree,
      (el) => el.type === 'button' && 'data-activity-dismiss' in el.props,
    )
    expect(dismissButton).not.toBeNull()
    ;(dismissButton!.props as { onClick: () => void }).onClick()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('projects one current menu into both the compact top slot and toolbar', () => {
    const compact = localToolbarModel('side', 60)
    const menu = vi.spyOn(toolbar, 'useComposerMenu')
    const surface = vi
      .spyOn(floating, 'FloatingSurface')
      .mockImplementation(({ open, className }) => (open ? <div className={className} /> : null))
    try {
      for (const openMenu of ['context', 'runtime', 'permission', null] as const) {
        menu.mockReturnValue({ openMenu, setOpenMenu: vi.fn() })
        const html = renderToStaticMarkup(<AgentPanelView model={compact} />)
        expect(html.includes('agent-context-usage-menu')).toBe(openMenu === 'context')
        expect(html.includes('agent-runtime-menu')).toBe(openMenu === 'runtime')
        expect(html.includes('class="agent-composer-menu agent-permission-options"')).toBe(
          openMenu === 'permission',
        )
      }
    } finally {
      surface.mockRestore()
      menu.mockRestore()
    }
  })

  it('embeds resources, skills, @ trigger, and context usage in the compact side layout', () => {
    const compactLocal = localToolbarModel('side', 94)
    const centerLocal = localToolbarModel('center', 94)

    const compactHtml = renderToStaticMarkup(<AgentPanelView model={compactLocal} />)
    expect(compactHtml).toContain('agent-input-card tone-critical')
    expect(compactHtml).toContain('agent-input-top-slot tone-critical')
    expect(compactHtml).not.toContain('agent-resource-bar-label')
    expect(compactHtml).not.toContain('agent-skill-strip-label')
    expect(compactHtml).toContain('aria-label="挂载资源到会话"')
    expect(compactHtml).toContain('>LCD.PcbDoc<')
    expect(compactHtml).not.toContain('@ LCD.PcbDoc')
    expect(compactHtml).toContain('>方案拷问<')
    expect(compactHtml).toContain('agent-chat-usage-button critical')
    expect(compactHtml).toContain('>建议压缩<')
    expect(compactHtml.match(/data-agent-action="contextUsage"/gu)).toHaveLength(1)
    expect(compactHtml).not.toContain('data-agent-landmark="context"')
    expect(compactHtml).toContain('data-agent-action="diagnostics"')
    expect(compactHtml).not.toContain('会话信息')
    expect(compactHtml).toContain('agent-panel-status')
    expect(compactHtml).toContain('agent-panel-header-main has-note')
    expect(compactHtml).toContain('agent-chat-edit-icon')
    expect(compactHtml).toContain('class="agent-chat-note"')

    const centerHtml = renderToStaticMarkup(<AgentPanelView model={centerLocal} />)
    expect(centerHtml).not.toContain('data-agent-landmark="context"')
    expect(centerHtml).toContain('data-agent-action="diagnostics"')
    expect(centerHtml).toContain('agent-chat-compact')
    expect(centerHtml).toContain('agent-input-top-slot')
    expect(centerHtml).not.toContain('agent-resource-bar-label')
    expect(centerHtml).not.toContain('agent-skill-strip-label')
    expect(centerHtml).not.toContain('@ LCD.PcbDoc')
    expect(centerHtml).toContain('agent-chat-usage-button critical')
  })

  it('hides unreported context usage when unsupported, shows placeholder when supported, and shows actual snapshot regardless', () => {
    const unsupported = model('remote', 'idle')
    const unsupportedHtml = renderToStaticMarkup(<AgentPanelView model={unsupported} />)
    expect(unsupportedHtml).not.toContain('data-agent-action="contextUsage"')
    expect(unsupportedHtml).not.toContain('上下文待上报')

    const supported = model('local', 'idle')
    supported.composer.toolbar.contextUsageSupported = true
    const supportedHtml = renderToStaticMarkup(<AgentPanelView model={supported} />)
    expect(supportedHtml).toContain('data-agent-action="contextUsage"')
    expect(supportedHtml).toContain('上下文待上报')

    const reported = model('remote', 'idle')
    reported.composer.toolbar.contextUsageSupported = false
    reported.composer.toolbar.contextUsage = {
      model: 'gemini-4-neon',
      totalTokens: 50_000,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      percentage: 25,
      categories: [],
      isAutoCompactEnabled: false,
      autoCompactThreshold: null,
      capturedAt: 1,
    }
    const reportedHtml = renderToStaticMarkup(<AgentPanelView model={reported} />)
    expect(reportedHtml).toContain('data-agent-action="contextUsage"')
    expect(reportedHtml).toContain('>25%<')
    expect(reportedHtml).not.toContain('上下文待上报')
  })
})

function localToolbarModel(variant: 'side' | 'center', usagePercent: number): AgentPanelViewModel {
  const base = model('local', 'idle')
  base.variant = variant
  base.header.editTitle = {
    id: 'conv-1',
    annotation: '主控板 v2.1 核对',
    save: vi.fn(),
  }
  base.composer.enhancements = {
    mountedResources: {
      items: [
        {
          id: 'res-1',
          kind: 'file',
          label: 'LCD.PcbDoc',
          detail: '/board/LCD.PcbDoc',
          ref: { type: 'file', path: '/board/LCD.PcbDoc' },
        },
      ],
      onRemove: vi.fn(),
      onOpen: vi.fn(),
    },
    mountedSkills: {
      items: [{ skillId: 'grill-me', version: 1 }],
      availableSkills: [
        {
          skillId: 'grill-me',
          name: 'grill-me',
          version: 1,
          label: '方案拷问',
          description: '拷问假设',
          source: 'builtin',
          available: true,
          contentHash: 'hash-1',
        },
      ],
      onRemove: vi.fn(),
    },
  }
  base.composer.toolbar = {
    runtime: {
      label: 'Codex',
      management: {
        settings: DEFAULT_SETTINGS,
        runtimeBinding: { kind: 'codex' },
        canChangeRuntime: true,
        onRuntimeChange: vi.fn(),
        onOpenSettings: vi.fn(),
      },
    },
    permissionMode: 'strict',
    loading: false,
    contextUsage: {
      model: 'gpt-5.3-codex',
      totalTokens: 243_000,
      maxTokens: 258_000,
      rawMaxTokens: 258_000,
      percentage: usagePercent,
      categories: [],
      isAutoCompactEnabled: true,
      autoCompactThreshold: 220_000,
      capturedAt: 1,
    },
    contextCompaction: {
      status: 'idle',
      trigger: null,
      preTokens: null,
      postTokens: null,
      error: null,
      updatedAt: null,
    },
    canCompact: true,
    onPermissionModeChange: vi.fn(),
    onCompactContext: vi.fn(),
    onOpenResourceMenu: vi.fn(),
    onOpenSkillMenu: vi.fn(),
    onAddImages: vi.fn(),
  }
  return base
}

function findElement(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
): React.ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findElement(child, predicate)
      if (match) return match
    }
    return null
  }
  if (!React.isValidElement(node)) return null
  const element = node as React.ReactElement<Record<string, unknown>>
  if (typeof element.type === 'function') {
    const fn = element.type as (props: Record<string, unknown>) => React.ReactNode
    return findElement(fn(element.props), predicate)
  }
  if (predicate(element)) return element
  return findElement(element.props.children as React.ReactNode, predicate)
}

function model(
  runtime: 'local' | 'remote',
  scenario: 'idle' | 'messages' | 'running' | 'error' | 'permission',
): AgentPanelViewModel {
  return {
    runtime,
    variant: 'side',
    timelineKey: `${runtime}:conversation`,
    header: {
      title: 'Agent',
      runtimeLabel: runtime,
      status: { tone: 'ready', label: '已就绪', detail: '已就绪' },
      diagnostics: { state: 'enabled', label: '诊断', onInvoke: () => undefined },
    },
    notices:
      scenario === 'error'
        ? [{ id: 'error', tone: 'error', title: 'Agent 离线', detail: '连接失败' }]
        : [],
    activities: [],
    permissions:
      scenario === 'permission'
        ? [
            {
              id: 'permission',
              title: '请求执行操作',
              rows: [{ label: '操作', value: '写入文件' }],
              actions: [
                {
                  id: 'approve',
                  label: '允许',
                  tone: 'approve',
                  onInvoke: () => undefined,
                },
              ],
            },
          ]
        : [],
    timeline:
      scenario === 'messages' || scenario === 'running'
        ? [
            {
              kind: 'message',
              id: 'message',
              conversationId: 'conversation',
              workspaceKey: 'workspace',
              message: {
                id: 'message',
                role: 'assistant',
                content: [{ type: 'text', text: '消息' }],
                rawText: '消息',
                timestamp: 1,
                isStreaming: scenario === 'running',
              },
            },
          ]
        : [],
    composer: {
      value: '',
      placeholder: '输入消息',
      canSubmit: false,
      submitting: scenario === 'running',
      stopCapability:
        scenario === 'running'
          ? runtime === 'remote'
            ? { state: 'enabled' }
            : { state: 'disabled', reason: '当前 Runtime 不支持停止' }
          : { state: 'hidden' },
      stopLabel: runtime === 'remote' ? '停止等待' : undefined,
      onChange: () => undefined,
      onSubmit: () => undefined,
      toolbar: { runtime: { label: 'Codex' }, loading: scenario === 'running' },
    },
  }
}
