// @vitest-environment jsdom
import { composerHandleOf } from '../../features/agent-composer/composer-handle'
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  composerPresentation,
  ProjectConversation,
  type ProjectSession,
} from './project-conversation'
import { createAgentConversationState } from '../../features/agent-conversations/conversation-state'
import {
  localSuggestionSource,
  manualSuggestionHistory,
} from '../../features/agent-conversations/payload'
import {
  deliverPromptSuggestion,
  registerPromptSuggestionTurn,
} from '../../features/agent-composer/use-prompt-suggestion'
import { AGY_BINDING, OPEN_CODE_BINDING } from '@shared/agent-runtime'
import { withMessageParts } from '@shared/message-parts'
import type { PromptSuggestionResult } from '@shared/prompt-suggestion'
import * as composerVoice from '../../features/voice-input/use-composer-voice-input'
import * as voiceController from '../../features/voice-input/voice-input-controller'
import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../common/Toast'
import {
  getRendererDiagnosticLogSnapshot,
  resetRendererDiagnosticsForTest,
} from '../../features/diagnostics/renderer-diagnostic-log'
import * as attachments from '../../features/agent-conversations/image-attachments'
import { beginLocalFileDrag } from '../../features/local-browse/local-file-drag'
import * as tabActions from '../../features/context-actions/domains/tab-conversation-actions'
import {
  cancelImageImport,
  moveImageImport,
  startImageImport,
  useImageImportJobs,
} from '../../features/agent-conversations/image-import-jobs'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { createMessageContextCommands } from '../../features/context-actions/domains/message-context-actions'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  focusAgentComposer,
  focusConversationComposer,
} from '../../features/markdown/markdown-navigation'

function session(): ProjectSession {
  return {
    title: '同一任务',
    context: { activeWorkspaceRef: { kind: 'global' } },
    runtime: 'remote',
    variant: 'side',
    timelineKey: 'device/project/session',
    status: { tone: 'ready', label: '就绪', detail: '' },
    diagnostics: { state: 'enabled', label: '诊断', onInvoke: vi.fn() },
    permissions: [],
    notices: [],
    timeline: [
      {
        kind: 'message',
        detached: true,
        id: 'm',
        workspaceKey: 'w',
        conversationId: 's',
        message: {
          id: 'm',
          role: 'user',
          content: [{ type: 'text', text: '第一条' }],
          rawText: '第一条',
          timestamp: 1,
        },
      },
    ],
    input: {
      textareaRef: React.createRef(),
      available: true,
      running: true,
      value: '第二条',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
      stopCapability: { state: 'enabled' },
      toolbar: { runtime: { label: 'Codex' } },
      images: {
        scope: 'fixture:images',
        items: [],
        getImages: () => [],
        accept: vi.fn(),
        onRemove: vi.fn(),
      },
    },
  }
}
describe('project conversation interaction policy', () => {
  it('limits visible history to this workspace and ignores welcome, thinking and incomplete output', () => {
    const c = createAgentConversationState('agent-123-test')
    const reply = {
      ...c.messages[0],
      id: 'reply',
      rawText: 'secret thinking',
      content: [{ type: 'text' as const, text: '正文' }],
    }
    expect(
      manualSuggestionHistory([
        ...c.messages,
        { ...reply, isStreaming: true },
        {
          ...reply,
          content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'tool output' }],
        },
      ]),
    ).toBeUndefined()
    expect(
      manualSuggestionHistory([reply, { ...reply, role: 'system', id: 'workspace-binding-1' }]),
    ).toBeUndefined()
    expect(manualSuggestionHistory([reply])).toEqual({
      lastReply: 'reply',
      recentTurns: [{ role: 'assistant', text: '正文' }],
    })
    const long = manualSuggestionHistory(
      Array(10).fill({ ...reply, content: [{ type: 'text', text: 'a'.repeat(1500) }] }),
    )!
    expect(long.recentTurns.length).toBeLessThanOrEqual(6)
    expect(long.recentTurns.map((t) => t.text).join('').length).toBe(4000)
    expect(manualSuggestionHistory(Array(10).fill(reply))!.recentTurns).toHaveLength(6)
    const failed = { ...reply, id: 'failed', role: 'user' as const, rawText: 'a'.repeat(1500) }
    const older = manualSuggestionHistory([reply, ...Array(7).fill(failed)])
    expect(older?.recentTurns[0]).toEqual({ role: 'assistant', text: '正文' })
    expect(older?.recentTurns.map((t) => t.text).join('').length).toBeLessThanOrEqual(4000)
    c.messages.push(reply)
    expect(localSuggestionSource(c)?.runId).toBe('reply')
    c.runtimeBinding = AGY_BINDING
    expect(localSuggestionSource(c)).toMatchObject({
      runId: 'reply',
      runtime: 'agy',
    })
    expect(localSuggestionSource(c)?.manualTurns?.()).toEqual([{ role: 'assistant', text: '正文' }])
    c.handoff = { switching: true }
    expect(localSuggestionSource(c)).toBeUndefined()
    c.handoff = undefined
    c.runtimeBinding = OPEN_CODE_BINDING
    expect(localSuggestionSource(c)).toBeUndefined()
  })

  it('gives reply priority and never dispatches a queued draft through an unsupported shortcut', () => {
    const { input } = session()
    const decide = () => composerPresentation(input, '⌘Enter')
    expect(decide()).toMatchObject({ submitLabel: '加入队列', canSubmit: true })
    expect(decide().placeholder).not.toContain('改变方向')
    input.running = false
    input.queue = {
      items: [],
      pauseReason: '编辑中',
      onPause: vi.fn(),
      onResume: vi.fn(),
      onEdit: vi.fn(),
      onRemove: vi.fn(),
    }
    expect(decide().submitLabel).toBe('加入队列')
    input.reply = 'pending'
    expect(decide().submitLabel).toBe('直接回复')
    input.reply = 'submitting'
    expect(decide().canSubmit).toBe(false)
    input.reply = undefined
    input.stopping = true
    expect(decide()).toMatchObject({ canSubmit: false, stopLabel: '正在停止' })
  })
  it('blocks partial sends during image preparation or after a capability is withdrawn', () => {
    const { input } = session()
    const failed = { busy: false, blocked: true, error: '导入失败', cancel: vi.fn() }
    expect(composerPresentation(input, null, failed).canSubmit).toBe(false)
    input.value = ''
    input.hasContent = true
    input.images = undefined
    expect(composerPresentation(input, null).canSubmit).toBe(true)
    input.available = false
    expect(composerPresentation(input, null).canSubmit).toBe(false)
  })
})
describe('mounted project conversation', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('requestAnimationFrame', () => 0)
    Object.defineProperty(window, 'cclinkStudio', {
      configurable: true,
      value: { window: { focusRenderer: async () => {} } },
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    useContextMenuStore.getState().hide()
    await React.act(async () => root.unmount())
    cancelImageImport('fixture:images')
    vi.restoreAllMocks()
    host.remove()
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  })
  it.each(['local', 'remote'] as const)(
    'shares undo between views only for the same %s draft key',
    async (runtime) => {
      const s = session()
      s.runtime = runtime
      s.timelineKey = 'same-timeline-' + runtime
      const render = async (
        draftKey: string,
        value: string,
        variant: 'side' | 'center' = 'side',
      ) => {
        await React.act(async () =>
          root.render(
            <ProjectConversation
              session={{ ...s, variant, input: { ...s.input, value, draftKey } }}
            />,
          ),
        )
        return composerHandleOf(host.querySelector('.agent-input'))!
      }
      const undo = async () => {
        await React.act(async () => {
          host.querySelector('.agent-input')!.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'z',
              metaKey: true,
              cancelable: true,
              bubbles: true,
            }),
          )
        })
      }
      await render('scope-a', 'first')
      await render('scope-a', 'edited')
      const other = await render('scope-b', 'second')
      await undo()
      expect(other.draft).toBe('second')
      const same = await render('scope-a', 'edited', 'center')
      await undo()
      expect(same.draft).toBe('first')
    },
  )
  function mountDraft(initial = '') {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const data = session()
    data.timelineKey = 'undo-test-' + ++nextConversation
    data.runtime = 'local'
    data.context.activeWorkspaceRef = { kind: 'local', path: '/undo' }
    data.input.running = false
    const render = () => root.render(<ProjectConversation session={{ ...data }} />)
    const change = (value: string) => {
      data.input.value = value
      render()
    }
    data.input.onChange = change
    data.input.onSubmit = vi.fn(() => {
      data.input.suggestionSource = undefined
      change('')
    })
    React.act(() => change(initial))
    const input = () => composerHandleOf(host.querySelector('.agent-input'))!
    input().focus()
    const key = (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, ...init, bubbles: true, cancelable: true })
      React.act(() => {
        input().element.dispatchEvent(event)
      })
      return event.defaultPrevented
    }
    const undo = () => key('z', { metaKey: true })
    const redo = () => key('Z', { metaKey: true, shiftKey: true })
    return { data, input, change, key, undo, redo, render }
  }

  let nextConversation = 0
  function mountSuggestionDraft(withReply = true) {
    const draft = mountDraft()
    const { data, render } = draft
    const request = vi.fn(() => new Promise<PromptSuggestionResult>(() => {}))
    const cancel = vi.fn(async () => {})
    Object.assign(window.cclinkStudio, {
      agent: { requestPromptSuggestion: request, cancelPromptSuggestion: cancel },
    })
    const conversation = createAgentConversationState(`agent-${++nextConversation}-test`, {
      workspaceRef: data.context.activeWorkspaceRef,
    })
    conversation.lastRunId = 'failed'
    conversation.runStatus = 'failed'
    const addReply = () => {
      conversation.messages.push({ ...conversation.messages[0], id: 'valid' })
    }
    if (withReply) addReply()
    data.input.suggestionSource = localSuggestionSource(conversation)
    React.act(render)
    const expectSilent = () => {
      expect(request).not.toHaveBeenCalled()
      expect(data.input.onSubmit).not.toHaveBeenCalled()
      expect(host.querySelector('.agent-prompt-suggestion')).toBeNull()
      expect(draft.input().element.hasAttribute('aria-description')).toBe(false)
      expect(useToastStore.getState().visible).toBe(false)
    }
    return { ...draft, conversation, request, cancel, addReply, expectSilent }
  }

  it.each(['Tab', 'Enter'] as const)(
    'requests once on empty %s with valid local history and never traps Tab when ineligible',
    (trigger) => {
      const { input, key, change, data, request, cancel, addReply, expectSilent } =
        mountSuggestionDraft(false)
      expect(key('Tab')).toBe(false)
      expect(key('Tab', { shiftKey: true })).toBe(false)
      key('Enter')
      expectSilent()
      addReply()
      expect(key('Tab', { shiftKey: true })).toBe(false)
      React.act(() => change('草稿'))
      expect(key('Tab')).toBe(false)
      expect(input().value).toBe('草稿')
      React.act(() => change(''))
      expect(key('Tab', { repeat: true })).toBe(false)
      expect(key('Tab', { isComposing: true })).toBe(false)
      expectSilent()
      expect(key(trigger)).toBe(true)
      expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runId: 'failed' }))
      expect(input().element.getAttribute('aria-description')).toBe('正在生成建议… · Esc 取消。')
      expect(key('Tab')).toBe(true)
      expect(key('Tab', { shiftKey: true })).toBe(false)
      expect(cancel).not.toHaveBeenCalled()
      key('Enter')
      expect(request).toHaveBeenCalledTimes(1)
      expect(key('Escape')).toBe(true)
      expect(cancel).toHaveBeenCalledOnce()
      expect(input().element.hasAttribute('aria-description')).toBe(false)
      expect(data.input.onSubmit).not.toHaveBeenCalled()
    },
  )

  it('binds suggestions to the selected agy model and cancels pending generation on model change', () => {
    const { conversation, data, render, key, request, cancel } = mountSuggestionDraft()
    conversation.runtimeBinding = AGY_BINDING
    for (const modelId of ['gemini-4-neon', null]) {
      conversation.modelOverride = modelId
      data.input.suggestionSource = localSuggestionSource(conversation)
      React.act(render)
      expect(key('Tab')).toBe(true)
      expect(request).toHaveBeenLastCalledWith(
        expect.objectContaining({ expectedRuntime: 'agy', modelId }),
      )
    }
    expect(cancel).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(['Tab', 'Enter'] as const)(
    'requests a suggestion on empty %s in a local conversation with hubSource',
    (trigger) => {
      const { conversation, data, render, input, key, request } = mountSuggestionDraft()
      conversation.hubSource = 'example/hub'
      data.input.suggestionSource = localSuggestionSource(conversation)
      React.act(render)
      expect(input().value).toBe('')
      expect(key(trigger)).toBe(true)
      expect(request).toHaveBeenCalledOnce()
      expect(data.input.onSubmit).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['Enter', 'Enter'],
    ['Enter', 'Tab'],
    ['Tab', 'Tab'],
    ['Tab', 'Enter'],
  ] as const)(
    'generates on %s, adopts with %s and sends only on a fresh Enter',
    async (trigger, accept) => {
      const { input, data, key, request } = mountSuggestionDraft()
      request.mockResolvedValueOnce({ status: 'ok', suggestion: '补充键盘测试' })
      await React.act(async () => {
        expect(key(trigger)).toBe(true)
      })
      expect(request).toHaveBeenCalledOnce()
      expect(input().value).toBe('')
      expect(input().element.getAttribute('aria-description')).toBe(
        '建议：补充键盘测试。按 Tab 或 Enter 采纳，Esc 忽略。',
      )
      expect(key(accept)).toBe(true)
      expect(input().value).toBe('补充键盘测试')
      expect(input().selectionStart).toBe(input().value.length)
      expect(input().selectionEnd).toBe(input().value.length)
      expect(key(accept, { repeat: true })).toBe(accept === 'Enter')
      if (accept === 'Tab') expect(key('Tab')).toBe(false)
      expect(data.input.onSubmit).not.toHaveBeenCalled()
      key('Enter')
      expect(data.input.onSubmit).toHaveBeenCalledOnce()
      expect(request).toHaveBeenCalledOnce()
    },
  )

  it.each(['image', 'collapsed text', 'temporary file', 'blocked image'])(
    'prioritizes the pending %s over manual suggestions with an empty body',
    (kind) => {
      const { data, input, key, request, render, expectSilent } = mountSuggestionDraft()
      const draft = data.input
      if (kind === 'collapsed text') {
        draft.value = withMessageParts({
          body: '',
          refs: [],
          files: [{ id: 1, text: '文'.repeat(2000) }],
        })
      } else if (kind === 'temporary file') {
        draft.hasContent = true
        draft.enhancements = {
          mountedResources: {
            items: [
              {
                id: 'file',
                kind: 'file',
                messageOnly: true,
                label: 'a.txt',
                ref: { type: 'file', path: '/a.txt' },
              },
            ],
            onOpen: vi.fn(),
            onRemove: vi.fn(),
          },
        }
      } else {
        draft.images!.items = [
          { id: 'img', name: 'a.png', mediaType: 'image/png', size: 4, data: 'iVBORw==' },
        ]
        if (kind === 'blocked image') draft.images!.unavailableReason = '当前模型不支持图片'
      }
      React.act(render)
      expect(input().value).toBe('')
      expect(composerPresentation(draft, null).canSubmit).toBe(kind !== 'blocked image')
      expect(key('Tab')).toBe(false)
      key('Enter')
      if (kind === 'blocked image') expectSilent()
      else expect(draft.onSubmit).toHaveBeenCalledOnce()
      expect(request).not.toHaveBeenCalled()
    },
  )

  it.each([
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { shiftKey: true },
    { altKey: true },
    { metaKey: true },
    { ctrlKey: true },
  ])('does not request on protected Enter or capture protected Tab %j', (init) => {
    const { key, expectSilent } = mountSuggestionDraft()
    expect(key('Tab', init)).toBe(false)
    key('Enter', init)
    expectSilent()
  })

  it('only finishes recording on Enter during voice input', () => {
    vi.spyOn(composerVoice, 'useComposerVoiceInput').mockReturnValue({
      owner: 'recording',
      active: true,
      toggle: vi.fn(),
    })
    const finish = vi.spyOn(voiceController, 'finishVoiceInput').mockResolvedValue()
    const { key, expectSilent } = mountSuggestionDraft()
    expect(key('Enter')).toBe(true)
    expect(finish).toHaveBeenCalledOnce()
    expectSilent()
  })

  it.each(['@', '/'])(
    'reserves Enter and Tab for the %s picker even with no matches',
    (trigger) => {
      const { data, key, render, expectSilent } = mountSuggestionDraft()
      const onPick = vi.fn()
      const picker = {
        open: true,
        selectedIndex: 0,
        onActiveIndexChange: vi.fn(),
        onPick,
        onRequestClose: vi.fn(),
      }
      data.input.enhancements =
        trigger === '@'
          ? {
              resourceCandidates: {
                ...picker,
                items: [
                  {
                    id: 'file',
                    kind: 'file',
                    label: 'a.txt',
                    ref: { type: 'file', path: '/a.txt' },
                    source: 'workspace',
                    searchText: 'a.txt',
                  },
                ],
              },
            }
          : {
              skillCandidates: {
                ...picker,
                items: [
                  {
                    kind: 'command',
                    key: 'compact',
                    command: {
                      name: 'compact',
                      source: 'studio',
                      description: '压缩',
                      argumentHint: '重点',
                    },
                  },
                ],
              },
            }
      React.act(render)
      const candidates =
        data.input.enhancements.resourceCandidates ?? data.input.enhancements.skillCandidates!
      expect(key('Enter')).toBe(true)
      expect(onPick).toHaveBeenCalledExactlyOnceWith(candidates.items[0])
      candidates.items = []
      React.act(render)
      expect(key('Tab')).toBe(true)
      expect(key('Tab', { shiftKey: true })).toBe(false)
      key('Enter')
      expect(onPick).toHaveBeenCalledOnce()
      expectSilent()
    },
  )

  it('keeps a cached suggestion out of toolbar navigation', async () => {
    const { data, render, key, input, request } = mountSuggestionDraft()
    request.mockResolvedValueOnce({ status: 'ok', suggestion: '继续检查' })
    await React.act(async () => {
      key('Enter')
    })
    expect(host.querySelector('.agent-prompt-suggestion')).not.toBeNull()
    data.input.toolbar.menuRequest = { menu: 'runtime', nonce: 1 }
    React.act(render)
    expect(document.querySelector('.agent-runtime-menu')).not.toBeNull()
    expect(key('Tab')).toBe(false)
    key('Enter')
    expect(input().value).toBe('')
    expect(request).toHaveBeenCalledOnce()
  })

  it('does not request from the focused input while the toolbar menu is open', () => {
    const { data, render, key, input, expectSilent } = mountSuggestionDraft()
    data.input.toolbar.menuRequest = { menu: 'runtime', nonce: 1 }
    React.act(render)
    expect(document.querySelector('.agent-runtime-menu')).not.toBeNull()
    expect(document.activeElement).toBe(input().element)
    expect(key('Tab')).toBe(false)
    key('Enter')
    expectSilent()
  })

  it.each([
    'disabled',
    'cclink',
    'codexhost',
    'running',
    'approval',
    'question',
    'queued',
    'paused',
    'read-only',
    'unfocused',
  ] as const)('keeps empty Enter silent when %s', (state) => {
    const { data, key, input, render, expectSilent } = mountSuggestionDraft()
    const { settings } = useSettingsStore.getState()
    try {
      if (state === 'disabled') {
        React.act(() =>
          useSettingsStore.setState({ settings: { ...settings, promptSuggestions: false } }),
        )
      } else if (state === 'cclink' || state === 'codexhost') {
        data.runtime = 'remote'
        data.context.activeWorkspaceRef = {
          kind: 'remote',
          transport: state,
          endpointId: 'host',
          workspaceId: 'project',
          path: '/project',
        }
      } else if (state === 'running') data.input.running = true
      else if (state === 'approval')
        data.permissions = [{ id: 'approval', title: '请求审批', rows: [], actions: [] }]
      else if (state === 'question') {
        data.timeline = [
          {
            kind: 'question',
            id: 'q',
            question: {
              id: 'q',
              title: '待回答',
              maxAnswerLength: 4096,
              questions: [{ id: 'scope', question: '范围', options: [{ label: '全部' }] }],
              onSubmit: vi.fn(),
            },
          },
        ]
      } else if (state === 'queued' || state === 'paused') {
        data.input.queue = {
          items: state === 'queued' ? [{ id: 'q', content: 'waiting', pendingImages: [] }] : [],
          pauseReason: state === 'paused' ? '已暂停' : undefined,
          onEdit: vi.fn(),
          onRemove: vi.fn(),
          onPause: vi.fn(),
          onResume: vi.fn(),
        }
      } else if (state === 'read-only') data.input.disabled = true
      else input().element.blur()
      React.act(render)
      key('Enter')
      expect(key('Tab')).toBe(false)
      expect(key('Tab', { repeat: true })).toBe(false)
      expectSilent()
    } finally {
      if (state === 'disabled') React.act(() => useSettingsStore.setState({ settings }))
    }
  })

  it.each([
    ['unavailable', '建议生成失败，按 Tab 或 Enter 重试', 'Enter'],
    ['unavailable', '建议生成失败，按 Tab 或 Enter 重试', 'Tab'],
    ['empty', '暂无合适建议', 'Enter'],
    ['empty', '暂无合适建议', 'Tab'],
  ] as const)(
    'retries %s immediately on %s and clears the previous notice',
    async (status, notice, retryKey) => {
      const { request, key, data, input } = mountSuggestionDraft()
      request.mockResolvedValueOnce({ status })
      await React.act(async () => {
        key('Enter')
      })
      expect(host.textContent).toContain(notice)
      expect(request).toHaveBeenCalledOnce()
      expect(key(retryKey)).toBe(true)
      expect(request).toHaveBeenCalledTimes(2)
      expect(host.textContent).not.toContain(notice)
      expect(input().element.getAttribute('aria-description')).toBe('正在生成建议… · Esc 取消。')
      expect(data.input.onSubmit).not.toHaveBeenCalled()
    },
  )

  it.each([
    { running: true, draft: '' },
    { running: false, draft: '' },
    { running: true, draft: '保留草稿' },
  ])(
    'lets Escape bubble before delivery (running=$running, draft="$draft")',
    ({ running, draft }) => {
      const { data, key, change, render } = mountDraft(draft)
      const turn = {
        conversationId: 'escape',
        runtime: 'codex',
        runId: `escape-${running}-${draft.length}`,
      }
      const ghost = () => host.querySelector('.agent-prompt-suggestion')
      React.act(() => {
        registerPromptSuggestionTurn({ ...turn, workspaceKey: '/undo' })
        data.input.running = running
        data.input.suggestionSource = { ...turn, completed: !running }
        render()
      })
      expect(ghost()).toBeNull()
      const bubbled = vi.fn()
      document.body.addEventListener('keydown', bubbled)
      try {
        expect(key('Escape')).toBe(false)
        expect(bubbled).toHaveBeenCalledOnce()
        React.act(() => {
          data.input.running = false
          data.input.suggestionSource = { ...turn, completed: true }
          change('')
        })
        React.act(() =>
          deliverPromptSuggestion({
            ...turn,
            workspaceKey: '/undo',
            type: 'prompt_suggestion',
            suggestion: '检查窄屏',
          }),
        )
        if (draft) {
          expect(ghost()?.textContent).toContain('检查窄屏')
          expect(key('Escape')).toBe(true)
          expect(bubbled).toHaveBeenCalledOnce()
        }
        expect(ghost()).toBeNull()
      } finally {
        document.body.removeEventListener('keydown', bubbled)
      }
    },
  )

  it('restores the suggestion after undo, ignores draft Escape and undoes only the draft clear after sending', () => {
    const { data, input, key, undo, redo, render, change } = mountDraft()
    const turn = {
      workspaceKey: '/undo',
      conversationId: 'undo',
      runtime: 'codex',
      runId: 'suggest',
    }
    const ghost = () => host.querySelector('.agent-prompt-suggestion')?.textContent
    React.act(() => {
      registerPromptSuggestionTurn(turn)
      data.input.suggestionSource = { ...turn, completed: true }
      render()
      deliverPromptSuggestion({ ...turn, type: 'prompt_suggestion', suggestion: '检查窄屏' })
    })
    expect(ghost()).toContain('检查窄屏')
    key('Enter')
    key('Enter', { repeat: true })
    expect(data.input.onSubmit).not.toHaveBeenCalled()
    expect(input().value).toBe('检查窄屏')
    key('Escape')
    expect(ghost()).toBeUndefined()
    undo()
    expect(input().value).toBe('')
    expect(ghost()).toContain('检查窄屏')
    redo()
    expect(input().value).toBe('检查窄屏')
    React.act(() => change('补充'))
    undo()
    key('Enter')
    expect(data.input.onSubmit).toHaveBeenCalledOnce()
    expect(input().value).toBe('')
    undo()
    expect(input().value).toBe('检查窄屏')
    redo()
    expect(input().value).toBe('')
    expect(data.input.onSubmit).toHaveBeenCalledOnce()
    expect(ghost()).toBeUndefined()
  })

  it('undoes history navigation and menu completion one step at a time and isolates timelines', () => {
    const { data, input, change, key, undo, redo, render } = mountDraft()
    key('ArrowUp')
    expect(input().value).toBe('第一条')
    key('ArrowDown')
    expect(input().value).toBe('')
    undo()
    expect(input().value).toBe('第一条')
    undo()
    expect(input().value).toBe('')
    data.input.enhancements = {
      skillCandidates: {
        open: true,
        selectedIndex: 0,
        items: [
          {
            kind: 'command',
            key: 'compact',
            command: {
              name: 'compact',
              source: 'studio',
              description: '压缩',
              argumentHint: '重点',
            },
          },
        ],
        onActiveIndexChange: vi.fn(),
        onRequestClose: vi.fn(),
        onPick: () => {
          data.input.enhancements = undefined
          change('/compact ')
        },
      },
    }
    React.act(() => change('/co'))
    key('Tab')
    expect(input().value).toBe('/compact ')
    undo()
    expect(input().value).toBe('/co')
    redo()
    expect(input().value).toBe('/compact ')
    undo()
    data.timelineKey = 'other'
    data.input.value = '独立草稿'
    React.act(render)
    expect(undo()).toBe(true)
    expect(input().value).toBe('独立草稿')
    expect(redo()).toBe(true)
    expect(input().value).toBe('独立草稿')
  })

  it.each(['', '正文'])(
    'undoes collapse, removal and restoration of a long paste with body "%s"',
    (body) => {
      const { data, input, undo, redo } = mountDraft(body)
      const text = '长文本'.repeat(700) + '  '
      const paste = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(paste, 'clipboardData', {
        value: { files: [], items: [], getData: () => text },
      })
      React.act(() => {
        input().element.dispatchEvent(paste)
      })
      const full = data.input.value
      const card = () => host.querySelector('.pasted-text-card')
      expect(full).toContain(text)
      expect(input().value).toBe(body)
      undo()
      expect(card()).toBeNull()
      expect(data.input.value).toBe(body)
      redo()
      expect(data.input.value).toBe(full)
      React.act(() => host.querySelector<HTMLButtonElement>('.pasted-text-remove')!.click())
      expect(data.input.value).toBe(body)
      undo()
      expect(data.input.value).toBe(full)
      React.act(() => host.querySelector<HTMLButtonElement>('.pasted-text-open')!.click())
      React.act(() =>
        [...document.querySelectorAll('button')]
          .find((button) => button.textContent === '还原为正文')!
          .click(),
      )
      expect(input().value).toBe(body ? body + '\n' + text : text)
      expect(card()).toBeNull()
      undo()
      expect(input().value).toBe(body)
      expect(data.input.value).toBe(full)
      expect(card()).not.toBeNull()
      redo()
      expect(input().value).toBe(body ? body + '\n' + text : text)
    },
  )

  describe('capture active Tab', () => {
    const png = 'data:image/png;base64,iVBORw=='
    const alert = () => host.querySelector('.agent-image-preparation[role=alert]')?.textContent
    const button = () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action=captureActiveTab]')!
    let workbench: HTMLElement
    let viewport: HTMLElement
    let previous: ReturnType<typeof useTabStore.getState>
    beforeEach(() => {
      previous = useTabStore.getState()
      workbench = document.body.appendChild(document.createElement('div'))
      workbench.className = 'workbench'
      workbench.innerHTML = `
        <div class="editor-group"><div class="workbench-content" data-workbench-content-tab="left"></div></div>
        <div class="editor-group focused"><div class="workbench-content" data-workbench-content-tab="right"></div></div>`
      viewport = workbench.querySelector<HTMLElement>('.focused .workbench-content')!
      viewport.getBoundingClientRect = () => new DOMRect(300, 90, 420, 550)
      useTabStore.setState({
        tabs: [{ id: 'right', type: 'browser', title: '部署记录', icon: '', tabScope: 'hub:a' }],
        activeTabId: 'right',
        tabScope: 'hub:a',
      })
    })
    afterEach(async () => {
      await React.act(async () => useTabStore.setState(previous, true))
      workbench.remove()
      useToastStore.getState().dismiss()
    })

    it.each(['browser', 'editor', 'terminal'] as const)(
      'imports the focused %s screenshot once and restores focus',
      async (type) => {
        const data = session()
        const capturePage = vi.fn().mockResolvedValue(png)
        const captureWorkbenchTab = vi.fn().mockResolvedValue(png)
        Object.assign(window.cclinkStudio, { browser: { capturePage } })
        Object.assign(window.cclinkStudio.window, { captureWorkbenchTab })
        const draft = data.input.images!
        draft.getImages = () => draft.items
        draft.accept = (items) => {
          draft.items = items
        }
        const prepared: AgentImageAttachment = {
          id: 'capture',
          name: 'capture.png',
          mediaType: 'image/png',
          size: 4,
          data: 'iVBORw==',
        }
        const importer = vi
          .spyOn(attachments, 'importAgentImageFiles')
          .mockResolvedValue({ attachments: [prepared], errors: [] })
        useTabStore.setState({ tabs: [{ ...useTabStore.getState().tabs[0], type }] })
        await React.act(async () => root.render(<ProjectConversation session={data} />))
        const capture = button()
        expect(host.querySelectorAll('[data-agent-action=captureActiveTab]')).toHaveLength(1)
        expect(
          capture.previousElementSibling?.querySelector('[data-agent-action=addContext]'),
        ).toBeTruthy()
        expect(capture.className).toBe('agent-composer-icon-btn')
        expect(capture.textContent).toBe('')
        expect(capture.querySelectorAll('svg')).toHaveLength(1)
        expect(capture.disabled).toBe(false)
        expect(capture.title).toBe('截取当前标签页：部署记录')
        expect(capture.getAttribute('aria-label')).toBe(capture.title)
        await React.act(async () => {
          capture.click()
          capture.click()
        })
        expect(captureWorkbenchTab).toHaveBeenCalledExactlyOnceWith('right')
        expect(capturePage).not.toHaveBeenCalled()
        expect(importer).toHaveBeenCalledOnce()
        const [image] = Array.from(importer.mock.calls[0][0])
        expect(image).toBeInstanceOf(File)
        expect(image).toMatchObject({ type: 'image/png', size: 4 })
        expect(draft.items).toEqual([prepared])
        expect(host.querySelectorAll('.agent-image-attachment')).toHaveLength(1)
        expect(document.activeElement).toBe(data.input.textareaRef.current?.element)
      },
    )

    async function beginCapture() {
      const data = session()
      data.input.running = false
      const draft = data.input.images!
      draft.getImages = () => draft.items
      draft.accept = (items) => {
        draft.items = [...draft.items, ...items]
      }
      const submit = vi.fn(() => {
        sent.push([...draft.items])
      })
      const sent: AgentImageAttachment[][] = []
      data.input.onSubmit = submit
      let resolve!: (value: string | null) => void
      const captureWorkbenchTab = vi.fn(
        () =>
          new Promise<string | null>((done) => {
            resolve = done
          }),
      )
      Object.assign(window.cclinkStudio.window, { captureWorkbenchTab })
      vi.spyOn(attachments, 'importAgentImageFiles').mockImplementation(async (files) => {
        const [file] = Array.from(files)
        const id = file.name === 'paste.png' ? 'paste' : 'capture'
        return {
          attachments: [{ id, name: file.name, mediaType: 'image/png', size: 4, data: 'iVBORw==' }],
          errors: [],
        }
      })
      const render = () =>
        React.act(async () => root.render(<ProjectConversation session={{ ...data }} />))
      await render()
      React.act(() => {
        button().click()
        expect(captureWorkbenchTab).toHaveBeenCalledExactlyOnceWith('right')
        expect(useImageImportJobs.getState().jobs[draft.scope]).toMatchObject({
          busy: true,
          pending: 1,
        })
      })
      const send = (via: 'click' | 'Enter') =>
        React.act(() => {
          if (via === 'click')
            host.querySelector<HTMLButtonElement>('[data-agent-action=send]')!.click()
          else
            host
              .querySelector('.agent-input')!
              .dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }),
              )
        })
      const finish = (result: string | null = png) =>
        React.act(async () => {
          resolve(result)
        })
      return { data, draft, sent, render, send, finish }
    }

    it.each(['click', 'Enter'] as const)(
      'waits for capture on %s and sends exactly once with the image',
      async (via) => {
        const { send, sent, finish } = await beginCapture()
        send(via)
        send(via)
        expect(sent).toHaveLength(0)
        expect(host.textContent).toContain('将自动发送')
        await finish()
        expect(sent.map((batch) => batch.map((item) => item.id))).toEqual([['capture']])
      },
    )

    it('keeps the text and reports failed capture in the attachment tray without sending', async () => {
      const { send, sent, finish } = await beginCapture()
      send('click')
      await finish(null)
      expect(sent).toHaveLength(0)
      expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('第二条')
      expect(alert()).toContain('截取标签页失败')
      expect(useToastStore.getState().message).toBeFalsy()
      expect(button().disabled).toBe(false)
    })

    it('cancels automatic send when the user edits the text during capture', async () => {
      const { data, draft, send, sent, finish, render } = await beginCapture()
      send('Enter')
      data.input.value = '修改后的文字'
      await render()
      await finish()
      expect(sent).toHaveLength(0)
      expect(draft.items.map((item) => item.id)).toEqual(['capture'])
      expect(composerHandleOf(host.querySelector('.agent-input'))!.value).toBe('修改后的文字')
    })

    it.each([false, true])(
      'keeps a concurrent paste when the capture target changes: %s',
      async (switchTab) => {
        const { draft, finish } = await beginCapture()
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', {
          value: { files: [new File(['a'], 'paste.png', { type: 'image/png' })] },
        })
        React.act(() => {
          host.querySelector('.agent-input')!.dispatchEvent(event)
        })
        if (switchTab) {
          React.act(() => useTabStore.setState({ activeTabId: null }))
          React.act(() => useTabStore.setState({ activeTabId: 'right' }))
        }
        await finish()
        expect(draft.items.map((item) => item.id)).toEqual(
          switchTab ? ['paste'] : ['capture', 'paste'],
        )
        if (switchTab) expect(alert()).toContain('截图区域已变化')
      },
    )

    it('keeps an in-flight capture when a temporary conversation receives its permanent ID', async () => {
      const { data, draft, finish, render } = await beginCapture()
      const permanent = { ...draft, scope: 'remote:permanent', items: [] as AgentImageAttachment[] }
      permanent.getImages = () => permanent.items
      permanent.accept = (items) => {
        permanent.items.push(...items)
      }
      React.act(() => {
        moveImageImport(draft.scope, permanent)
        data.input.images = permanent
        data.timelineKey = permanent.scope
      })
      await render()
      await finish()
      expect(draft.items).toHaveLength(0)
      expect(permanent.items.map((item) => item.id)).toEqual(['capture'])
      expect(useImageImportJobs.getState().jobs[permanent.scope]).toBeUndefined()
    })

    it('explains missing image support, inactive, out-of-scope and invisible Tabs', async () => {
      const data = session()
      const [tab] = useTabStore.getState().tabs
      const disabled = (reason: string) => {
        expect(button().disabled).toBe(true)
        expect(button().title).toBe(reason)
        expect(button().getAttribute('aria-label')).toBe(reason)
      }
      await React.act(async () => root.render(<ProjectConversation session={data} />))
      await React.act(async () => useTabStore.setState({ activeTabId: null }))
      disabled('左侧没有激活的标签页')
      await React.act(async () => useTabStore.setState({ activeTabId: 'right', tabScope: 'hub:b' }))
      disabled('左侧没有激活的标签页')
      await React.act(async () =>
        useTabStore.setState({
          tabScope: 'hub:a',
          tabs: [{ ...tab, workspaceRef: { kind: 'local', path: '/other' } }],
        }),
      )
      disabled('左侧没有激活的标签页')
      viewport.getBoundingClientRect = () => new DOMRect()
      await React.act(async () => useTabStore.setState({ tabs: [tab] }))
      disabled('左侧工作台当前不可见')
      data.input.images!.unavailableReason = '设备已离线'
      await React.act(async () => root.render(<ProjectConversation session={{ ...data }} />))
      disabled('设备已离线')
      data.input.images = undefined
      await React.act(async () => root.render(<ProjectConversation session={{ ...data }} />))
      disabled('当前会话不支持添加图片')
    })

    it('discards a DOM capture if resizing could expose another pane', async () => {
      useTabStore.setState({ tabs: [{ ...useTabStore.getState().tabs[0], type: 'editor' }] })
      Object.assign(window.cclinkStudio.window, {
        captureWorkbenchTab: async () => {
          viewport.getBoundingClientRect = () => new DOMRect(300, 90, 300, 550)
          return png
        },
      })
      const importer = vi.spyOn(attachments, 'importAgentImageFiles')
      await React.act(async () => root.render(<ProjectConversation session={session()} />))
      await React.act(async () => button().click())
      expect(alert()).toContain('截图区域已变化')
      expect(importer).not.toHaveBeenCalled()
    })

    it.each(['failed', 'loading', 'new'] as const)(
      'uses the Studio viewport on the %s browser page',
      async (state) => {
        const browser = useBrowserStore.getState()
        const capturePage = vi.fn().mockResolvedValue('data:image/png;base64,b2xk')
        const captureWorkbenchTab = vi.fn().mockResolvedValue(png)
        Object.assign(window.cclinkStudio, { browser: { capturePage } })
        Object.assign(window.cclinkStudio.window, { captureWorkbenchTab })
        const importer = vi
          .spyOn(attachments, 'importAgentImageFiles')
          .mockResolvedValue({ attachments: [], errors: [] })
        try {
          browser.ensureTab('right', state === 'new' ? 'about:blank' : 'https://old.example')
          if (state !== 'new') browser.beginNavigation('right', 'https://next.example')
          if (state === 'failed')
            browser.failNavigation('right', 'https://next.example', 'ERR_FAILED')
          await React.act(async () => root.render(<ProjectConversation session={session()} />))
          await React.act(async () => button().click())
          expect(captureWorkbenchTab).toHaveBeenCalledExactlyOnceWith('right')
          expect(capturePage).not.toHaveBeenCalled()
          expect(importer).toHaveBeenCalledOnce()
        } finally {
          await React.act(async () => useBrowserStore.setState(browser, true))
        }
      },
    )

    it('disables registered local application screenshots before invoking IPC', async () => {
      const initialUrl = 'https://studio-local-' + 'a'.repeat(32) + '.invalid/'
      useTabStore.setState({ tabs: [{ ...useTabStore.getState().tabs[0], initialUrl }] })
      const captureWorkbenchTab = vi.fn()
      Object.assign(window.cclinkStudio.window, { captureWorkbenchTab })
      await React.act(async () => root.render(<ProjectConversation session={session()} />))
      expect(button().disabled).toBe(true)
      expect(button().title).toBe('项目应用不支持截图')
      expect(button().getAttribute('aria-label')).toBe(button().title)
      button().click()
      expect(captureWorkbenchTab).not.toHaveBeenCalled()
    })

    it('reports a failed capture without falling back to a hidden page', async () => {
      const capturePage = vi.fn()
      Object.assign(window.cclinkStudio, { browser: { capturePage } })
      Object.assign(window.cclinkStudio.window, { captureWorkbenchTab: async () => null })
      await React.act(async () => root.render(<ProjectConversation session={session()} />))
      await React.act(async () => button().click())
      expect(alert()).toContain('截取标签页失败')
      expect(button().disabled).toBe(false)
      expect(capturePage).not.toHaveBeenCalled()
    })

    it.each(['draft', 'Tab', 'workspace'] as const)(
      'discards late results after a %s switch',
      async (change) => {
        const workspace = useWorkspaceStore.getState()
        let finish!: (value: string) => void
        const captureWorkbenchTab = vi.fn(
          () =>
            new Promise<string>((resolve) => {
              finish = resolve
            }),
        )
        Object.assign(window.cclinkStudio.window, { captureWorkbenchTab })
        const importer = vi.spyOn(attachments, 'importAgentImageFiles')
        await React.act(async () => root.render(<ProjectConversation session={session()} />))
        await React.act(async () => button().click())
        expect(button().disabled).toBe(true)
        try {
          if (change === 'draft') {
            const next = session()
            next.input.images!.scope = 'other'
            await React.act(async () => root.render(<ProjectConversation session={next} />))
          } else if (change === 'Tab') {
            const [tab] = useTabStore.getState().tabs
            await React.act(async () =>
              useTabStore.setState({ tabs: [tab, { ...tab, id: 'left' }], activeTabId: 'left' }),
            )
            await React.act(async () => useTabStore.setState({ activeTabId: 'right' }))
          } else {
            await React.act(async () =>
              useWorkspaceStore.setState({
                activeWorkspaceRef: { kind: 'local', path: '/other' },
                generation: workspace.generation + 1,
              }),
            )
            await React.act(async () =>
              useWorkspaceStore.setState({
                activeWorkspaceRef: workspace.activeWorkspaceRef,
                generation: workspace.generation + 2,
              }),
            )
          }
          await React.act(async () => finish(png))
          expect(importer).not.toHaveBeenCalled()
          if (change === 'draft') expect(alert()).toBeUndefined()
          else expect(alert()).toContain('截图区域已变化')
          expect(button().disabled).toBe(false)
        } finally {
          await React.act(async () => useWorkspaceStore.setState(workspace, true))
        }
      },
    )
  })

  it('mounts dropped paths only for an explicit local target and confirms remote images first', async () => {
    const attach = vi.spyOn(tabActions, 'attachLocalEntry').mockResolvedValue(undefined)
    const showMessageBox = vi.fn().mockResolvedValue({ response: 1 })
    const renderFile = vi.fn()
    Object.assign(window.cclinkStudio, {
      fs: { resolveLocalFile: async (path: string) => ({ path, size: 10 }), renderFile },
      dialog: { showMessageBox },
    })
    const data = session()
    data.editTitle = { id: 'remote-title', save: vi.fn() }
    const drop = async (path: string) => {
      await React.act(async () => root.render(<ProjectConversation session={data} />))
      const entries = new Map<string, string>()
      const transfer = {
        setData: (key: string, value: string) => entries.set(key, value),
        getData: (key: string) => entries.get(key),
      } as unknown as DataTransfer
      beginLocalFileDrag(transfer, path)
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: transfer })
      await React.act(async () => {
        host.querySelector('.agent-input')!.dispatchEvent(event)
      })
      expect(event.defaultPrevented).toBe(true)
    }
    await drop('/project/notes.md')
    expect(attach).not.toHaveBeenCalled()
    expect(useToastStore.getState().message).toContain('不支持附加本机文件')
    useToastStore.getState().dismiss()
    await drop('/project/image.png')
    expect(showMessageBox).toHaveBeenCalledOnce()
    expect(renderFile).not.toHaveBeenCalled()
    data.runtime = 'local'
    data.editTitle = undefined
    data.input.localAttachmentConversationId = 'local-target'
    await drop('/project/notes.md')
    expect(attach).toHaveBeenCalledWith('/project/notes.md', 'local-target')
  })
  it('offers local files to a remote conversation that accepts copies', async () => {
    let finish!: (value: { cancelled: boolean; errors: string[] }) => void
    const attach = vi.fn(
      (
        _paths: string[],
        _images: string[],
        _current: () => boolean,
        onProgress: (label: string) => void,
      ) => {
        onProgress('正在上传 a.pdf')
        return new Promise<{ cancelled: boolean; errors: string[] }>((resolve) => {
          finish = resolve
        })
      },
    )
    Object.assign(window.cclinkStudio, { fs: { pathForFile: () => '/Users/me/Desktop/a.pdf' } })
    const data = session()
    data.input.attachRemoteFiles = attach
    const render = () => React.act(async () => root.render(<ProjectConversation session={data} />))
    const paste = async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      const files = [new File(['x'], 'a.pdf', { type: 'application/pdf' })]
      Object.defineProperty(event, 'clipboardData', { value: { files, types: ['Files'] } })
      await React.act(async () => {
        host.querySelector('.agent-input')!.dispatchEvent(event)
      })
    }
    await render()
    await paste()
    expect(attach).toHaveBeenCalledOnce()
    expect(attach.mock.calls[0]![0]).toEqual(['/Users/me/Desktop/a.pdf'])
    expect(attach.mock.calls[0]![2]()).toBe(true)
    expect(host.querySelector('.agent-upload-progress')!.textContent).toBe('正在上传 a.pdf')
    await paste()
    expect(attach).toHaveBeenCalledOnce()
    await React.act(async () => finish({ cancelled: false, errors: ['a.pdf：失败'] }))
    expect(host.querySelector('.agent-upload-progress')).toBeNull()
    expect(useToastStore.getState().message).toContain('a.pdf：失败')
    useToastStore.getState().dismiss()
    // Another draft must not receive a file whose copy finishes late.
    await paste()
    data.input.draftKey = 'another'
    await render()
    expect(attach.mock.calls[1]![2]()).toBe(false)
  })
  it('disables queue editing while a new selection is mounted in an otherwise empty draft', async () => {
    const data = session()
    data.input.value = ''
    data.input.queue = {
      items: [{ id: 'q', content: 'waiting', pendingImages: [] }],
      onEdit: vi.fn(),
      onRemove: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
    }
    data.input.enhancements = {
      mountedResources: {
        items: [
          { id: 'range', kind: 'file-range', label: 'selection', ref: { type: 'file-range' } },
        ],
        onOpen: vi.fn(),
        onRemove: vi.fn(),
      },
    }
    const render = () => React.act(async () => root.render(<ProjectConversation session={data} />))
    await render()
    const edit = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('.agent-message-queue button')).find(
        (button) => button.textContent === '编辑',
      )!
    expect(edit().disabled).toBe(true)
    data.input.enhancements = undefined
    await render()
    expect(edit().disabled).toBe(false)
  })
  it('ignores a paste event without clipboard data', async () => {
    const data = session()
    await React.act(async () => root.render(<ProjectConversation session={data} />))
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: null })
    host.querySelector('.agent-input')!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(data.input.onChange).not.toHaveBeenCalled()
  })

  it('never pastes the text fallback of an unavailable Finder file into a remote draft', async () => {
    const data = session()
    data.runtime = 'remote'
    await React.act(async () => root.render(<ProjectConversation session={data} />))
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const getData = vi.fn(() => '/private/report.pdf')
    Object.defineProperty(event, 'clipboardData', {
      value: { types: ['text/plain', 'Files'], files: [], getData },
    })
    await React.act(async () => {
      host.querySelector('.agent-input')!.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(getData).not.toHaveBeenCalled()
    expect(data.input.onChange).not.toHaveBeenCalled()
    expect(useToastStore.getState().message).toContain('重新复制')
    useToastStore.getState().dismiss()
  })

  it.each([
    ['reply', '当前问题只接收文字回复'],
    ['disabled', '当前会话暂不可编辑'],
  ] as const)('rejects image input consistently when %s', async (mode, reason) => {
    const data = session()
    const importer = vi.spyOn(attachments, 'importAgentImageFiles')
    if (mode === 'reply') data.input.reply = 'pending'
    else data.input[mode] = true
    data.input.running = false
    await React.act(async () => root.render(<ProjectConversation session={data} />))
    const file = new File(['a'], 'image.png', { type: 'image/png' })
    for (const type of ['paste', 'drop']) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {
        value: { files: [file] },
      })
      host.querySelector('.agent-input')!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(useToastStore.getState().message).toBe(reason)
      useToastStore.getState().dismiss()
    }
    expect(importer).not.toHaveBeenCalled()
    await React.act(async () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action=addContext]')!.click(),
    )
    expect(document.body.textContent).toContain(reason)
  })

  it.each([
    'send',
    'edit',
    'cancel',
    'error',
    'switch',
    'add',
    'remove',
    'offline',
    'reading-scope',
    'file-upload',
  ] as const)('rechecks pending image-only submissions after %s', async (action) => {
    const data = session()
    data.input.running = false
    data.input.value = ''
    if (action === 'reading-scope') data.input.imageContext = () => 'all'
    if (action === 'file-upload') {
      data.input.attachRemoteFiles = () => new Promise(() => {})
      Object.assign(window.cclinkStudio, { fs: { pathForFile: () => '/tmp/a.pdf' } })
    }
    const scope = 'local:paste'
    const image = (id: string): AgentImageAttachment => ({
      id,
      name: id + '.png',
      size: 3,
      mediaType: 'image/png',
      data: 'AQID',
    })
    let items = action === 'remove' ? [image('old')] : []
    const get = () => items
    const add = (next: AgentImageAttachment[]) => {
      items = [...items, ...next]
    }
    function View({ target }: { target: string }) {
      return (
        <ProjectConversation
          session={{
            ...data,
            timelineKey: target,
            input: {
              ...data.input,
              images: { scope: target, items, getImages: get, accept: add, onRemove: vi.fn() },
            },
          }}
        />
      )
    }
    const render = (target = scope) => React.act(async () => root.render(<View target={target} />))
    const enter = () =>
      React.act(async () => {
        host
          .querySelector('.agent-input')!
          .dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
          )
      })
    await render()
    let finish!: () => void
    let done!: Promise<number>
    await React.act(async () => {
      done = startImageImport(scope, [], get, add, async () => {
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        return action === 'error'
          ? { attachments: [], errors: ['broken.png'] }
          : { attachments: [image('one')], errors: [] }
      })
    })
    await enter()
    await enter()
    expect(host.textContent).toContain('将自动发送')
    expect(data.input.onSubmit).not.toHaveBeenCalled()
    if (action === 'file-upload') {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [new File(['x'], 'a.pdf')] },
      })
      await React.act(async () => {
        host.querySelector('.agent-input')!.dispatchEvent(event)
      })
    }
    if (action === 'edit') data.input.value = 'later'
    if (action === 'reading-scope') data.input.imageContext = () => 'project:example'
    if (action === 'offline') data.input.available = false
    if (action === 'remove') items = []
    if (action === 'add')
      await React.act(async () => {
        void startImageImport(scope, [], get, add, async () => ({
          attachments: [image('two')],
          errors: [],
        }))
      })
    if (action === 'cancel')
      await React.act(async () =>
        host.querySelector<HTMLButtonElement>('.agent-image-preparation button')!.click(),
      )
    await render(action === 'switch' ? 'local:other' : scope)
    await React.act(async () => {
      finish()
      await done
    })
    await render()
    expect(data.input.onSubmit).toHaveBeenCalledTimes(action === 'send' ? 1 : 0)
    if (action === 'error') {
      expect(host.textContent).toContain('知道了')
      await render('local:other')
      await render()
      expect(host.textContent).toContain('broken.png')
      expect(host.querySelector<HTMLButtonElement>('[data-agent-action=send]')!.disabled).toBe(true)
    }
    await React.act(async () => cancelImageImport(scope))
  })
  it.each(['local', 'remote'] as const)(
    'restores only the same %s request after a history-only snapshot without input',
    async (runtime) => {
      const data = session()
      data.runtime = runtime
      const original = vi.fn()
      const restored = vi.fn()
      const render = (request: string, prompt = '分析范围', onSubmit = restored) => {
        data.timeline = request
          ? [
              {
                kind: 'question',
                id: request,
                question: {
                  id: 'same-message',
                  title: '调查',
                  maxAnswerLength: 4096,
                  questions: [
                    {
                      id: 'focus',
                      question: prompt,
                      multiSelect: true,
                      freeText: true,
                      options: [{ label: '历史' }, { label: '现状' }],
                    },
                  ],
                  onSubmit,
                },
              },
            ]
          : []
        return React.act(async () => root.render(<ProjectConversation session={data} />))
      }
      const inputs = () => host.querySelectorAll<HTMLInputElement>('.agent-question-card input')
      const values = () => [inputs()[0].checked, inputs()[1].checked, inputs()[2].value]
      await render('request', '分析范围', original)
      await React.act(async () => {
        inputs()[1].click()
        const text = inputs()[2]
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          text,
          '补充',
        )
        text.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(values()).toEqual([false, true, '补充'])
      await render('')
      expect(inputs()).toHaveLength(0)
      await render('request')
      expect(values()).toEqual([false, true, '补充'])
      expect(restored).not.toHaveBeenCalled()
      await React.act(async () =>
        host.querySelector<HTMLButtonElement>('.agent-question-card button')!.click(),
      )
      expect(restored.mock.calls).toEqual([[{ focus: ['现状', '补充'] }]])
      expect(original).not.toHaveBeenCalled()
      await render('request', '另一问题')
      expect(values()).toEqual([false, false, ''])
      await render('new-request')
      expect(values()).toEqual([false, false, ''])
      data.timelineKey += ':other'
      await render('request')
      expect(values()).toEqual([false, false, ''])
    },
  )
  it.each(['local', 'remote'] as const)(
    'preserves the focused second checkbox without input when only edge whitespace changes for %s',
    async (runtime) => {
      const data = session()
      data.runtime = runtime
      const submit = vi.fn()
      const render = (labels: string[]) => {
        data.timeline = [
          {
            kind: 'question',
            id: 'request',
            question: {
              id: 'survey',
              title: '调查',
              maxAnswerLength: 4096,
              questions: [
                {
                  id: 'focus',
                  question: '范围',
                  multiSelect: true,
                  options: labels.map((label) => ({ label })),
                },
              ],
              onSubmit: submit,
            },
          },
        ]
        return React.act(async () => root.render(<ProjectConversation session={data} />))
      }
      const boxes = () => [
        ...host.querySelectorAll<HTMLInputElement>('.agent-question-options input'),
      ]
      const checked = () => boxes().map((box) => box.checked)
      await render(['历史', '现状', '预测'])
      const [first, second] = boxes()
      await React.act(async () => {
        first.click()
        second.click()
        second.focus()
      })
      const change = vi.fn()
      host.addEventListener('change', change)
      for (const label of ['现状 ', '\t现状\n', '现状\r\n']) {
        await render(['历史', label, '预测'])
        expect(checked()).toEqual([true, true, false])
        expect(boxes()[1]).toBe(second)
        expect(document.activeElement).toBe(second)
      }
      expect(change).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
      await React.act(async () =>
        host.querySelector<HTMLButtonElement>('.agent-question-card button')!.click(),
      )
      expect(submit.mock.calls).toEqual([[{ focus: ['历史', '现状\r\n'] }]])
      await React.act(async () => second.click())
      await render(['历史', '现状', '预测'])
      expect(checked()).toEqual([true, false, false])
      await React.act(async () => second.click())
      await render(['历史', '其他', '预测'])
      expect(checked()).toEqual([true, false, false])
      await render(['历史', '现状 ', '现状'])
      expect(checked()).toEqual([true, false, false])
      await React.act(async () => boxes()[2].click())
      expect(checked()).toEqual([true, false, true])
    },
  )
  it('distinguishes deselection from card replacement without recording question data', async () => {
    resetRendererDiagnosticsForTest()
    const data = session()
    const render = (id: string) => {
      data.timeline = [
        {
          kind: 'question',
          id,
          question: {
            id,
            title: 'private-title',
            maxAnswerLength: 4096,
            questions: [
              {
                id: 'private-field',
                question: 'private-question',
                multiSelect: true,
                options: [{ label: 'private-first' }, { label: 'private-second' }],
              },
            ],
            onSubmit: vi.fn(),
          },
        },
      ]
      return React.act(async () => root.render(<ProjectConversation session={data} />))
    }
    const logs = () =>
      getRendererDiagnosticLogSnapshot()
        .entries.map((entry) => entry.message)
        .filter((message) => message.startsWith('[QuestionCard]'))
    await render('private-request')
    const boxes = host.querySelectorAll<HTMLInputElement>('.agent-question-options input')
    await React.act(async () => {
      boxes[0].click()
      boxes[1].click()
    })
    const before = logs()
    expect(before.at(-1)).toContain('"checkedCount":2')
    await render('private-request')
    expect(logs()).toEqual(before)
    // Simulate a DOM-only discrepancy. Copying diagnostics must sample before any
    // state update can re-render the controlled input, without changing the draft.
    boxes[1].checked = false
    await React.act(async () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action="diagnostics"]')!.click(),
    )
    expect(logs().at(-1)).toContain('[QuestionCard] snapshot')
    expect(logs().at(-1)).toContain('"checkedCount":2')
    expect(logs().at(-1)).toContain('"domCheckedCount":1')
    expect(data.diagnostics.onInvoke).toHaveBeenCalledOnce()
    boxes[1].checked = true
    await React.act(async () => boxes[1].click())
    expect(logs().at(-2)).toContain('"checked":false')
    expect(logs().at(-1)).toContain('"checkedCount":1')
    await render('private-next')
    expect(
      logs()
        .slice(-3)
        .map((line) => line.split(' ')[1]),
    ).toEqual(['inactive', 'active', 'selection'])
    expect(logs().at(-1)).toContain('"checkedCount":0')
    expect(logs().join(' ')).not.toContain('private-')
  })
  it('never submits a hidden option after the current question is refreshed', async () => {
    const data = session()
    const submit = vi.fn()
    const render = (labels: string[]) => {
      data.timeline = [
        {
          kind: 'question',
          id: 'survey',
          question: {
            id: 'survey',
            title: '调查',
            maxAnswerLength: 4096,
            questions: [
              {
                id: 'focus',
                question: '分析范围',
                multiSelect: true,
                options: labels.map((label) => ({ label })),
              },
            ],
            onSubmit: submit,
          },
        },
      ]
      return React.act(async () => root.render(<ProjectConversation session={data} />))
    }
    await render(['历史', '现状'])
    const labels = () => host.querySelectorAll<HTMLLabelElement>('.agent-question-card label')
    const button = () => host.querySelector<HTMLButtonElement>('.agent-question-card button')!
    await React.act(async () => labels()[0].click())
    await render(['现状', '预测'])
    expect(button().disabled).toBe(true)
    await React.act(async () => labels()[0].click())
    await render(['预测', '现状'])
    expect(labels()[1].querySelector('input')!.checked).toBe(true)
    await React.act(async () => button().click())
    expect(submit.mock.calls).toEqual([[{ focus: ['现状'] }]])
  })
  it.each(['pointerup', 'pointercancel', 'blur', 'ended'] as const)(
    'shows expiry after the held option immediately and never synthesizes a click on %s',
    async (end) => {
      const data = session()
      const submit = vi.fn()
      const render = (status?: 'expired' | 'ended') => {
        data.timeline = [
          {
            kind: 'question',
            id: 'request',
            question: {
              id: 'request',
              title: '调查',
              maxAnswerLength: 4096,
              status,
              questions: [
                {
                  id: 'focus',
                  question: '范围',
                  multiSelect: true,
                  options: [{ label: '历史' }, { label: '现状' }],
                },
              ],
              onSubmit: submit,
            },
          },
        ]
        return React.act(async () => root.render(<ProjectConversation session={data} />))
      }
      const pointer = (type: string, pointerId: number) =>
        Object.assign(new MouseEvent(type, { bubbles: true }), { pointerId, isPrimary: true })
      await render()
      const [first, second] = host.querySelectorAll<HTMLInputElement>(
        '.agent-question-options input',
      )
      const button = host.querySelector<HTMLButtonElement>('.agent-question-card button')!
      await React.act(async () => first.click())
      await React.act(async () => {
        second.dispatchEvent(pointer('pointerdown', 1))
      })
      await render('expired')
      await React.act(async () => {
        window.dispatchEvent(pointer('pointerup', 2))
      })
      const hint = host.querySelector('.agent-question-hint')!
      expect(hint.textContent).toContain('原问题等待已超时')
      expect(button.compareDocumentPosition(hint)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect(host.querySelectorAll('.agent-question-options input')[1]).toBe(second)
      expect(button.textContent).toBe('提交答案并继续')
      if (end === 'ended') {
        await render('ended')
        expect(second.disabled).toBe(true)
        expect(button.disabled).toBe(true)
      } else {
        await React.act(async () => {
          window.dispatchEvent(end === 'blur' ? new Event('blur') : pointer(end, 1))
        })
        expect(host.textContent).toContain('原问题等待已超时')
      }
      expect(first.checked).toBe(true)
      expect(second.checked).toBe(false)
      expect(submit).not.toHaveBeenCalled()
    },
  )
  it.each(['local', 'remote'] as const)(
    'preserves both selections through expiry and retry for %s questions',
    async (runtime) => {
      const data = session()
      data.runtime = runtime
      const submit = vi.fn()
      const render = (status?: 'expired', submitting = false) => {
        data.timeline = [
          {
            kind: 'question',
            id: 'survey',
            question: {
              id: 'survey',
              title: '调查',
              maxAnswerLength: 4096,
              status,
              submitting,
              questions: [
                {
                  id: 'focus',
                  question: '分析范围',
                  multiSelect: true,
                  options: [{ label: '历史' }, { label: '现状' }],
                },
              ],
              onSubmit: submit,
            },
          },
        ]
        return React.act(async () => root.render(<ProjectConversation session={data} />))
      }
      await render()
      const boxes = host.querySelectorAll<HTMLInputElement>('.agent-question-card input')
      expect(boxes.length).toBe(2)
      await React.act(async () => {
        boxes[0].click()
        boxes[1].click()
      })
      await render('expired')
      const button = () => host.querySelector<HTMLButtonElement>('.agent-question-card button')!
      await React.act(async () => button().click())
      await render('expired', true)
      expect(button().disabled).toBe(true)
      await render('expired')
      await React.act(async () => button().click())
      const answer = { focus: ['历史', '现状'] }
      expect(submit.mock.calls).toEqual([[answer], [answer]])
    },
  )
  it.each(['local', 'remote'] as const)(
    'uses identical IME, history, paste, picker and drop behavior for %s',
    async (runtime) => {
      const data = session()
      data.runtime = runtime
      data.input.running = true
      const importer = vi.spyOn(attachments, 'importAgentImageFiles').mockResolvedValue({
        attachments: [],
        errors: [],
      })
      await React.act(async () => root.render(<ProjectConversation session={data} />))
      const input = composerHandleOf(host.querySelector('.agent-input'))!
      const key = (key: string, init: KeyboardEventInit = {}) =>
        input.element.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }),
        )
      key('Enter', { isComposing: true })
      key('Enter', { shiftKey: true })
      key('Enter', { metaKey: true })
      expect(data.input.onSubmit).not.toHaveBeenCalled()
      key('Enter')
      expect(data.input.onSubmit).toHaveBeenCalledTimes(1)
      input.setSelectionRange(0, 0)
      key('ArrowUp')
      expect(data.input.onChange).toHaveBeenCalledWith('第一条')
      const file = new File(['abc'], 'file.png', { type: 'image/png' })
      for (const type of ['paste', 'drop']) {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {
          value: { files: [file] },
        })
        await React.act(async () => {
          input.element.dispatchEvent(event)
        })
        expect(event.defaultPrevented).toBe(true)
      }
      const picker = host.querySelector<HTMLInputElement>('input[type=file]')!
      Object.defineProperty(picker, 'files', { value: [file] })
      await React.act(async () => {
        picker.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(importer.mock.calls.map(([files]) => Array.from(files))).toEqual([
        [file],
        [file],
        [file],
      ])
      await React.act(async () =>
        host.querySelector<HTMLButtonElement>('[data-agent-action=addContext]')!.click(),
      )
      expect(document.body.textContent).toContain('当前会话不支持挂资源')
      expect(document.body.textContent).toContain('当前会话不支持挂技能')
    },
  )
  it.each(['local', 'remote'] as const)(
    'keeps a new selection made immediately after navigating %s history',
    async (runtime) => {
      const data = session()
      data.runtime = runtime
      const render = () =>
        React.act(async () => root.render(<ProjectConversation session={data} />))
      await render()
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        frames.push(callback),
      )
      const input = composerHandleOf(host.querySelector('.agent-input'))!
      input.focus()
      input.setSelectionRange(0, 0)
      input.element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp' }))
      data.input.value = '第一条'
      await render()
      expect(input.selectionStart).toBe(input.value.length)
      input.select()
      for (const frame of frames.splice(0)) frame(0)
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length])
    },
  )
  it('does not overwrite an edited history entry or focus another session on the next frame', async () => {
    const data = session()
    const render = () => React.act(async () => root.render(<ProjectConversation session={data} />))
    await render()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    )
    const input = composerHandleOf(host.querySelector('.agent-input'))!
    const key = (key: string) =>
      input.element.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }),
      )
    input.setSelectionRange(0, 0)
    key('ArrowUp')
    data.input.value = '第一条'
    await render()
    data.input.value = '第一条，补充内容'
    await render()
    key('ArrowDown')
    data.timelineKey = 'another-session'
    await render()
    for (const frame of frames.splice(0)) frame(0)
    expect(document.activeElement).not.toBe(host.querySelector('.agent-input'))
    expect(data.input.onChange).toHaveBeenCalledTimes(1)
  })
  it('restores the draft even if a new assistant message arrives while browsing', async () => {
    const data = session()
    const render = () => React.act(async () => root.render(<ProjectConversation session={data} />))
    await render()
    const input = composerHandleOf(host.querySelector('.agent-input'))!
    input.setSelectionRange(0, 0)
    input.element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp' }))
    data.input.value = '第一条'
    data.timeline = [
      ...data.timeline,
      {
        kind: 'message',
        id: 'new',
        conversationId: 's',
        workspaceKey: 'w',
        detached: true,
        message: {
          id: 'new',
          role: 'assistant',
          timestamp: 2,
          content: [{ type: 'text', text: '回答' }],
          rawText: '回答',
        },
      },
    ]
    await render()
    input.element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    expect(data.input.onChange).toHaveBeenLastCalledWith('第二条')
  })
  it.each(['center', 'side'] as const)(
    'opens the same editor from title and note in %s',
    async (variant) => {
      const data = session()
      data.variant = variant
      data.workbenchSessionId = 's'
      const save = vi.fn()
      data.editTitle = { id: 's', annotation: '标注', save }
      await React.act(async () => root.render(<ProjectConversation session={data} />))
      expect(Boolean(host.querySelector('[data-agent-action="open-tab"]'))).toBe(variant === 'side')
      for (const selector of ['.agent-chat-note', '.conversation-edit-title']) {
        await React.act(async () => host.querySelector<HTMLButtonElement>(selector)!.click())
        expect(host.querySelectorAll('.conversation-inline-form')).toHaveLength(1)
        await React.act(async () =>
          host
            .querySelector<HTMLFormElement>('.conversation-inline-form')!
            .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        )
        expect(save).toHaveBeenLastCalledWith('', '标注')
      }
      expect(save).toHaveBeenCalledTimes(2)
    },
  )
  it.each([false, true])(
    'keeps a live title change unless the user renames (rename: %s)',
    async (rename) => {
      const data = session()
      const save = vi.fn()
      data.editTitle = { id: 's', save }
      const render = (title: string) =>
        React.act(async () => root.render(<ProjectConversation session={{ ...data, title }} />))
      await render('首句')
      await React.act(async () =>
        host.querySelector<HTMLButtonElement>('.conversation-edit-title')!.click(),
      )
      const form = host.querySelector<HTMLFormElement>('.conversation-inline-form')!
      const [name, note] = form.querySelectorAll('input')
      const change = (field: HTMLInputElement, value: string) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value,
        )
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await React.act(async () => {
        change(note, '新标注')
        if (rename) change(name, '手动改名')
      })
      await render('主机标题')
      await React.act(async () =>
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
      )
      expect(save).toHaveBeenCalledWith(rename ? '手动改名' : '', '新标注')
    },
  )
  it('shares unsent answers only among mounted views of the same conversation', async () => {
    const side = session()
    side.timeline = [
      {
        kind: 'question',
        id: 'request',
        question: {
          id: 'q',
          title: '选择',
          maxAnswerLength: 80,
          onSubmit: vi.fn(),
          questions: [
            {
              id: 'field',
              question: '选项',
              multiSelect: true,
              options: [{ label: '保留' }, { label: '复查' }],
            },
          ],
        },
      },
    ]
    const tab = { ...session(), variant: 'center' as const, timeline: side.timeline }
    const render = (showSide: boolean, showTab: boolean) =>
      React.act(async () =>
        root.render(
          <>
            {showSide && <ProjectConversation session={side} />}
            {showTab && <ProjectConversation session={tab} />}
          </>,
        ),
      )
    const boxes = () =>
      Array.from(host.querySelectorAll<HTMLInputElement>('.agent-question-options input'))
    const values = () => boxes().map((box) => box.checked)
    await render(true, true)
    // Alternate views within the same event turn. Both choices must survive.
    await React.act(async () => {
      const controls = boxes()
      controls[0].click()
      controls[3].click()
    })
    expect(values()).toEqual([true, true, true, true])
    side.timelineKey = 'another'
    await render(true, true)
    expect(values()).toEqual([false, false, true, true])
    await render(false, true)
    expect(values()).toEqual([true, true])
    await render(false, false)
    await render(false, true)
    expect(values()).toEqual([false, false])
  })
  it('focuses exactly one matching composer when the same session also has a tab', async () => {
    const side = session()
    const tab = session()
    tab.variant = 'center'
    const bind = (conversationId: string) => ({
      target: { kind: 'thread' as const, conversationId, workspaceKey: 'w' },
      unavailable: () => null,
      onError: vi.fn(),
      steerSupported: true,
    })
    side.input.followUp = bind('s')
    tab.input.followUp = bind('s')
    const render = () =>
      React.act(async () =>
        root.render(
          <>
            <ProjectConversation session={tab} />
            <ProjectConversation session={side} />
          </>,
        ),
      )
    await render()
    const onFocus = vi.fn()
    host.addEventListener('focusin', onFocus)
    focusConversationComposer('s')
    expect(document.activeElement).toBe(side.input.textareaRef.current?.element)
    expect(onFocus).toHaveBeenCalledTimes(1)
    side.input.followUp = bind('another')
    await render()
    focusConversationComposer('s')
    expect(document.activeElement).toBe(tab.input.textareaRef.current?.element)
    focusAgentComposer()
    expect(document.activeElement).toBe(side.input.textareaRef.current?.element)
    expect(onFocus).toHaveBeenCalledTimes(3)
  })
  it('quotes only into the originating draft and rejects a stale menu after a session switch', async () => {
    const data = session()
    const local = useAgentStore.getState().input
    await React.act(async () => root.render(<ProjectConversation session={data} />))
    const quote = createMessageContextCommands().find(
      (c) => c.id === 'agent.quoteMessageInComposer',
    )!
    const message = host.querySelector('.agent-message')!
    message.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const target = useContextMenuStore.getState().target!
    expect(target.kind).toBe('message')
    const ctx = { source: 'context-menu' as const, target }
    await React.act(async () => {
      quote.action(ctx)
    })
    expect(data.input.onChange).toHaveBeenCalledWith('第二条\n\n> 第一条\n\n')
    expect(useAgentStore.getState().input).toBe(local)
    const next = session()
    next.timelineKey = 'other'
    await React.act(async () => root.render(<ProjectConversation session={next} />))
    expect(quote.enabled?.(ctx)).toBe(false)
    expect(() => quote.action(ctx)).toThrow()
    expect(next.input.onChange).not.toHaveBeenCalled()
  })
})
