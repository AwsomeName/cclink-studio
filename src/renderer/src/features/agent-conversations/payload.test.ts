import { beforeEach, describe, expect, it } from 'vitest'
import { agentSendMessageInputSchema } from '@shared/ipc/agent-schema'
import { useAgentStore } from '../../stores/agent-store'
import type { AgentMountedResource } from '../../types'
import { createAgentConversationState } from './conversation-state'
import {
  buildAgentSendPayload,
  MAX_FILE_RANGE_BYTES,
  MAX_FILE_RANGE_LINES,
  resolveAgentMessageText,
  transientMessageResources,
} from './payload'

describe('resolveAgentMessageText', () => {
  it('keeps typed instructions and distinguishes a selection with images from images alone', () => {
    const resources = [fileRangeResource({})]
    const images = [
      { id: 'img', name: 'a.png', mediaType: 'image/png' as const, size: 3, data: 'AQID' },
    ]
    expect(resolveAgentMessageText('  总结  ', resources, images)).toBe('总结')
    expect(resolveAgentMessageText('', resources, images)).toBe(
      '请结合当前对话查看我选中的文本和附带的图片。',
    )
  })

  it('does not send an empty draft with only ordinary resources or unusable selections', () => {
    expect(
      resolveAgentMessageText('  ', [
        { id: 'file', kind: 'file', label: 'a.md', ref: { type: 'file' } },
        fileRangeResource({ selectedText: '  ' }),
        fileRangeResource({ sourceSnapshot: '' }),
        fileRangeResource({ endLine: MAX_FILE_RANGE_LINES + 10 }),
      ]),
    ).toBe('')
  })
})

describe('buildAgentSendPayload', () => {
  describe('remote review context', () => {
    const context = (...reviews: string[]) => {
      const c = createAgentConversationState('review')
      c.messages = reviews.map((text, i) => ({
        id: 'review-' + i,
        role: 'system' as const,
        content: [{ type: 'text' as const, text }],
        rawText: text,
        timestamp: i,
      }))
      return buildAgentSendPayload('继续', c).reviewContext!
    }
    it('keeps both ends of one review that exceeds the budget', () => {
      const text = context('START' + 'x'.repeat(13000) + 'END')
      expect(text.length).toBeGreaterThan(11900)
      expect(text.length).toBeLessThanOrEqual(12000)
      expect(text.startsWith('START')).toBe(true)
      expect(text.endsWith('END')).toBe(true)
    })
    it('keeps the newest review whole and excerpts older ones in order', () => {
      const newest = 'NEW' + 'n'.repeat(7000)
      const text = context('OLD' + 'o'.repeat(9000), 'MID' + 'm'.repeat(9000), newest)
      expect(text.length).toBeLessThanOrEqual(12000)
      expect(text.endsWith(newest)).toBe(true)
      expect(text.indexOf('OLD')).toBeGreaterThanOrEqual(0)
      expect(text.indexOf('MID')).toBeGreaterThan(text.indexOf('OLD'))
    })
    it('leaves reviews within the budget untouched', () => {
      expect(context('one', 'two')).toBe('one\n\ntwo')
    })
  })
  it('accepts only the id on a mounted affair, never a path or a renderer-provided summary', () => {
    const affairId = '3f2b6c1e-8a4d-4c2e-9b1a-0d5e7f6a8b9c'
    const accepts = (ref: object, kind = 'owner-affair') =>
      agentSendMessageInputSchema.safeParse({
        message: '讨论',
        resources: [{ id: 'owner-affair:' + affairId, kind, label: '交办引用', ref }],
      }).success
    const ref = { type: 'owner-affair', affairId }
    expect(accepts(ref)).toBe(true)
    expect(accepts({ ...ref, path: '/another/project' })).toBe(false)
    expect(accepts({ ...ref, affair: { status: '已交付' } })).toBe(false)
    expect(accepts(ref, 'file')).toBe(false)
    expect(accepts({ ...ref, affairId: '../outside' })).toBe(false)
  })
  it('sends browser resources with absent optional fields through the strict IPC schema', () => {
    const conversation = createAgentConversationState('publishing-followup')
    conversation.mountedResources = [
      {
        id: 'browser-original-draft',
        kind: 'browser',
        label: '掘金发布页',
        detail: undefined,
        ref: { type: 'browser', tabId: 'original-tab', path: undefined, workspaceKey: null },
      },
    ]
    const before = structuredClone(conversation.mountedResources)
    const payload = buildAgentSendPayload('只读诊断', conversation)
    expect(agentSendMessageInputSchema.safeParse(payload).success).toBe(true)
    expect(payload.resources).toEqual([
      {
        id: 'browser-original-draft',
        kind: 'browser',
        label: '掘金发布页',
        ref: { type: 'browser', tabId: 'original-tab', workspaceKey: null },
      },
    ])
    expect(conversation.mountedResources).toEqual(before)
    conversation.mountedResources[0].ref.size = Number.NaN
    expect(
      agentSendMessageInputSchema.safeParse(buildAgentSendPayload('诊断', conversation)).success,
    ).toBe(false)
  })
  it('defaults old conversations to Claude Code and preserves explicit Codex ACP binding', () => {
    const conversation = createAgentConversationState('runtime-thread')
    expect(buildAgentSendPayload('hello', conversation).runtimeBinding).toEqual({ kind: 'codex' })
    delete conversation.runtimeBinding
    expect(buildAgentSendPayload('hello', conversation).runtimeBinding).toEqual({
      kind: 'claude-code',
    })

    conversation.runtimeBinding = { kind: 'acp', implementationId: 'codex-acp' }
    expect(buildAgentSendPayload('hello', conversation).runtimeBinding).toEqual({
      kind: 'acp',
      implementationId: 'codex-acp',
    })
  })
  const sessionCompatibilityFingerprint = 'a'.repeat(64)

  beforeEach(() => {
    useAgentStore.setState(useAgentStore.getInitialState(), true)
  })

  it('includes the persisted SDK session and conversation workspace', () => {
    const conversationId = useAgentStore.getState().createConversation({
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path: '/Users/apple/Desktop/previous-project' },
      },
    })
    useAgentStore
      .getState()
      .setSessionId('session-123', conversationId, sessionCompatibilityFingerprint)

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(buildAgentSendPayload('继续', conversation)).toMatchObject({
      message: '继续',
      sessionId: 'session-123',
      sessionCompatibilityFingerprint,
      configuration: expect.objectContaining({
        roleRef: { roleId: 'default-assistant', version: 1 },
        revision: 1,
      }),
      workspaceRef: { kind: 'local', path: '/Users/apple/Desktop/previous-project' },
    })
  })

  it('sends only versioned Skill references without renderer-owned content', () => {
    const conversationId = useAgentStore.getState().createConversation({
      mountedSkills: [{ skillId: 'grill-me', version: 1 }],
    })

    const payload = buildAgentSendPayload(
      '评审方案',
      useAgentStore.getState().conversations[conversationId],
    )

    expect(payload.skills).toEqual([{ skillId: 'grill-me', version: 1 }])
    expect(JSON.stringify(payload.skills)).not.toContain('Workflow')
  })

  it('includes bounded visible history and the latest todo state for recovery', () => {
    const conversationId = useAgentStore.getState().createConversation()
    const conversation = useAgentStore.getState().conversations[conversationId]!
    conversation.messages = [
      {
        id: 'user-1',
        role: 'user',
        content: [{ type: 'text', text: '按顺序读取第九篇和第十篇' }],
        rawText: '按顺序读取第九篇和第十篇',
        timestamp: 1,
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '不应进入连续性快照' },
          { type: 'text', text: '第九篇已经处理完成，接下来读取第十篇。' },
          {
            type: 'tool_use',
            id: 'todo-1',
            name: 'TodoWrite',
            input: {
              todos: [
                { content: '总结第九篇', status: 'completed' },
                { content: '读取第十篇', status: 'in_progress' },
              ],
            },
          },
        ],
        rawText: '不应进入连续性快照第九篇已经处理完成，接下来读取第十篇。',
        timestamp: 2,
      },
      {
        id: 'user-current',
        role: 'user',
        content: [{ type: 'text', text: '继续' }],
        rawText: '继续',
        timestamp: 3,
      },
    ]

    const payload = buildAgentSendPayload('继续', conversation)

    expect(payload.continuity).toEqual({
      recentMessages: [
        { role: 'user', text: '按顺序读取第九篇和第十篇' },
        { role: 'assistant', text: '第九篇已经处理完成，接下来读取第十篇。' },
      ],
      tasks: [
        { content: '总结第九篇', status: 'completed' },
        { content: '读取第十篇', status: 'in_progress' },
      ],
    })
    expect(JSON.stringify(payload.continuity)).not.toContain('不应进入连续性快照')
  })

  it('keeps recent user intent when assistant progress messages fill the tail', () => {
    const conversationId = useAgentStore.getState().createConversation()
    const conversation = useAgentStore.getState().conversations[conversationId]!
    conversation.messages = [
      {
        id: 'user-goal',
        role: 'user',
        content: [{ type: 'text', text: '先完成第九篇，再继续第十篇' }],
        rawText: '先完成第九篇，再继续第十篇',
        timestamp: 1,
      },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `assistant-${index}`,
        role: 'assistant' as const,
        content: [{ type: 'text' as const, text: `进度 ${index + 1}` }],
        rawText: `进度 ${index + 1}`,
        timestamp: index + 2,
      })),
    ]

    const continuity = buildAgentSendPayload('继续', conversation).continuity

    expect(continuity?.recentMessages[0]).toEqual({
      role: 'user',
      text: '先完成第九篇，再继续第十篇',
    })
    expect(continuity?.recentMessages.at(-1)).toEqual({ role: 'assistant', text: '进度 12' })
    expect(continuity?.recentMessages.length).toBeLessThanOrEqual(10)
  })

  it('sends the immutable markdown range snapshot with its source coordinates', () => {
    const conversationId = useAgentStore.getState().createConversation()
    const resource = fileRangeResource({
      sourceSnapshot: '## 第二节\n\n原始选区内容',
      selectedText: '原始选区内容',
    })
    useAgentStore.getState().addMountedResource(resource, conversationId)

    const payload = buildAgentSendPayload(
      '继续整理',
      useAgentStore.getState().conversations[conversationId],
    )

    expect(payload.resources).toEqual([
      expect.objectContaining({
        kind: 'file-range',
        ref: expect.objectContaining({
          path: '/workspace/guide.md',
          startLine: 8,
          endLine: 10,
          selectedText: '原始选区内容',
          sourceSnapshot: '## 第二节\n\n原始选区内容',
          snapshotHash: 'a'.repeat(64),
          dirty: true,
        }),
      }),
    ])
    expect(() => agentSendMessageInputSchema.parse(payload)).not.toThrow()
  })

  it('omits invalid snapshot hashes persisted by older Studio versions', () => {
    const conversationId = useAgentStore.getState().createConversation()
    useAgentStore
      .getState()
      .addMountedResource(fileRangeResource({ snapshotHash: 'deadbeef' }), conversationId)

    const payload = buildAgentSendPayload(
      '继续整理',
      useAgentStore.getState().conversations[conversationId],
    )

    expect(payload.resources?.[0]?.ref.snapshotHash).toBeUndefined()
    expect(() => agentSendMessageInputSchema.parse(payload)).not.toThrow()
  })

  it('drops markdown selections that exceed the per-range line or byte limits', () => {
    const conversationId = useAgentStore.getState().createConversation()
    useAgentStore.getState().addMountedResource(
      fileRangeResource({
        id: 'too-many-lines',
        endLine: 8 + MAX_FILE_RANGE_LINES,
        sourceSnapshot: 'line',
      }),
      conversationId,
    )
    useAgentStore.getState().addMountedResource(
      fileRangeResource({
        id: 'too-many-bytes',
        sourceSnapshot: '中'.repeat(MAX_FILE_RANGE_BYTES),
      }),
      conversationId,
    )

    const payload = buildAgentSendPayload(
      '继续整理',
      useAgentStore.getState().conversations[conversationId],
    )

    expect(payload.resources).toEqual([])
  })

  it('marks only file ranges as transient message resources', () => {
    const range = fileRangeResource({})
    const file: AgentMountedResource = {
      id: 'file:/workspace/guide.md',
      kind: 'file',
      label: 'guide.md',
      ref: { type: 'file', path: '/workspace/guide.md' },
    }

    expect(transientMessageResources([file, range])).toEqual([range])
  })

  it('sends pending images separately and keeps an immediate message preview outside the resource ref', () => {
    const conversationId = useAgentStore.getState().createConversation()
    const image = {
      id: 'image-1',
      name: 'screen.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    useAgentStore.getState().addPendingImages([image], conversationId)
    const conversation = useAgentStore.getState().conversations[conversationId]

    expect(buildAgentSendPayload('看看这里', conversation).images).toEqual([image])
    expect(transientMessageResources([], [image])).toEqual([
      {
        id: 'image-1',
        kind: 'image',
        label: 'screen.png',
        detail: 'image/png · 3 B',
        previewDataUrl: 'data:image/png;base64,AQID',
        ref: { type: 'image', mediaType: 'image/png', size: 3 },
      },
    ])
    expect(JSON.stringify(transientMessageResources([], [image])[0].ref)).not.toContain('AQID')
  })
})

function fileRangeResource(
  overrides: Partial<AgentMountedResource['ref']> & { id?: string },
): AgentMountedResource {
  const { id = 'file-range:guide:8:10', ...refOverrides } = overrides
  return {
    id,
    kind: 'file-range',
    label: 'guide.md:L8-L10',
    detail: '/workspace/guide.md 第 8-10 行',
    ref: {
      type: 'file-range',
      path: '/workspace/guide.md',
      tabId: 'tab-guide',
      format: 'markdown',
      startLine: 8,
      endLine: 10,
      sourceSnapshot: '## 第二节\n\n原始选区内容',
      selectedText: '原始选区内容',
      snapshotHash: 'a'.repeat(64),
      dirty: true,
      ...refOverrides,
    },
  }
}
