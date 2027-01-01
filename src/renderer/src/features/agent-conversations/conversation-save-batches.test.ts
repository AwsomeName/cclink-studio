import { describe, expect, it, vi } from 'vitest'
import { AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION } from '@shared/agent-conversation-persistence'
import { createAgentConversationState } from './conversation-state'
import { buildAgentConversationWorkspaceSnapshot } from './conversation-workspace-state'
import {
  buildConversationSaveBatches,
  markConversationDelta,
  countJsonNodes,
  MAX_CONVERSATION_SAVE_BATCH_BYTES,
  MAX_CONVERSATION_SAVE_BATCH_NODES,
  utf8ByteLength,
} from './conversation-save-batches'

function makeSnapshot(
  specs: Array<{
    id: string
    messages: Array<{ id: string; text: string }>
  }>,
  activeConversationId: string | null = specs[0]?.id ?? null,
) {
  const conversations = Object.fromEntries(
    specs.map((spec, index) => {
      const conv = createAgentConversationState(spec.id)
      return [
        spec.id,
        {
          ...conv,
          title: `会话 ${spec.id}`,
          createdAt: 1_000 + index,
          updatedAt: 2_000 + index,
          messages: spec.messages.map((msg, msgIndex) => ({
            id: msg.id,
            role: 'user' as const,
            rawText: msg.text,
            content: [{ type: 'text' as const, text: msg.text }],
            timestamp: 3_000 + msgIndex,
          })),
        },
      ]
    }),
  )
  return buildAgentConversationWorkspaceSnapshot(
    {
      conversations,
      conversationOrder: specs.map((spec) => spec.id),
      activeConversationId: activeConversationId ?? '',
    },
    null,
  )
}

describe('buildConversationSaveBatches', () => {
  it('carries the import cursor in every message batch', () => {
    const snapshot = makeSnapshot([
      {
        id: 'c',
        messages: [
          { id: 'u', text: 'a'.repeat(4000) },
          { id: 'a', text: 'b'.repeat(4000) },
        ],
      },
    ])
    const origin = { source: 'codex' as const, sessionId: 'session', lastTurnId: 'turn' }
    snapshot.conversations.c!.importedFrom = origin
    const batches = buildConversationSaveBatches(snapshot, { maxBytes: 6500 })
    expect(batches).toHaveLength(2)
    for (const batch of batches) expect(batch.conversations.c?.importedFrom).toEqual(origin)
  })
  it('默认上限为 8MiB 与 5 万 JSON 节点，小会话合并为单批', () => {
    expect(MAX_CONVERSATION_SAVE_BATCH_BYTES).toBe(8 * 1024 * 1024)
    expect(MAX_CONVERSATION_SAVE_BATCH_NODES).toBe(50_000)

    const snapshot = makeSnapshot([
      { id: 'c1', messages: [{ id: 'm1', text: '短消息一' }] },
      { id: 'c2', messages: [{ id: 'm2', text: '短消息二' }] },
    ])

    const batches = buildConversationSaveBatches(snapshot)
    expect(batches).toHaveLength(1)
    expect(Object.keys(batches[0]!.conversations)).toEqual(['c1', 'c2'])
    expect(batches[0]!.conversations.c1?.messageOrder).toBeUndefined()
    expect(batches[0]!.conversationOrder).toEqual(['c1', 'c2'])
    expect(batches[0]!.activeConversationId).toBe('c1')
    expect(batches[0]!.schemaVersion).toBe(AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION)
  })

  it('空 conversations（只改顺序或活动会话）也产生一批完整元数据', () => {
    const batches = buildConversationSaveBatches({
      schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
      conversations: {},
      conversationOrder: ['c1', 'c2'],
      activeConversationId: 'c2',
    })

    expect(batches).toEqual([
      {
        schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
        conversations: {},
        conversationOrder: ['c1', 'c2'],
        activeConversationId: 'c2',
      },
    ])
  })

  it('按 UTF-8 字节上限切分多个小会话，每批均不超限且携带完整顺序与活动会话', () => {
    const snapshot = makeSnapshot(
      [
        { id: 'c1', messages: [{ id: 'm1', text: '中文字节测试'.repeat(60) }] },
        { id: 'c2', messages: [{ id: 'm2', text: '中文字节测试'.repeat(60) }] },
        { id: 'c3', messages: [{ id: 'm3', text: '中文字节测试'.repeat(60) }] },
      ],
      'c2',
    )

    const singleBatch = buildConversationSaveBatches({
      ...snapshot,
      conversations: { c1: snapshot.conversations.c1! },
    })[0]!
    const singleBytes = utf8ByteLength(JSON.stringify(singleBatch))
    // 允许放进 2 个会话但放不下 3 个会话
    const maxBytes = singleBytes * 2 - 40

    const batches = buildConversationSaveBatches(snapshot, { maxBytes })
    expect(batches).toHaveLength(2)
    expect(Object.keys(batches[0]!.conversations)).toEqual(['c1', 'c2'])
    expect(Object.keys(batches[1]!.conversations)).toEqual(['c3'])
    for (const batch of batches) {
      expect(utf8ByteLength(JSON.stringify(batch))).toBeLessThanOrEqual(maxBytes)
      expect(batch.conversationOrder).toEqual(['c1', 'c2', 'c3'])
      expect(batch.activeConversationId).toBe('c2')
      expect(batch.schemaVersion).toBe(AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION)
    }
  })

  it('按 JSON 节点上限切分多个会话', () => {
    const snapshot = makeSnapshot([
      {
        id: 'c1',
        messages: Array.from({ length: 10 }, (_, idx) => ({ id: `a-${idx}`, text: `a${idx}` })),
      },
      {
        id: 'c2',
        messages: Array.from({ length: 10 }, (_, idx) => ({ id: `b-${idx}`, text: `b${idx}` })),
      },
    ])

    const c1OnlyNodes = countJsonNodes({
      ...snapshot,
      conversations: { c1: snapshot.conversations.c1! },
    })
    const maxNodes = c1OnlyNodes + 10

    const batches = buildConversationSaveBatches(snapshot, { maxNodes })
    expect(batches).toHaveLength(2)
    expect(Object.keys(batches[0]!.conversations)).toEqual(['c1'])
    expect(Object.keys(batches[1]!.conversations)).toEqual(['c2'])
    for (const batch of batches) {
      expect(countJsonNodes(batch)).toBeLessThanOrEqual(maxNodes)
    }
  })

  it('单会话超限时按消息拆成多批，每批携带会话其余字段与完整 messageOrder', () => {
    const snapshot = makeSnapshot(
      [
        { id: 'small', messages: [{ id: 's1', text: '小会话' }] },
        {
          id: 'huge',
          messages: [
            { id: 'h1', text: '甲'.repeat(200) },
            { id: 'h2', text: '乙'.repeat(200) },
            { id: 'h3', text: '丙'.repeat(200) },
            { id: 'h4', text: '丁'.repeat(200) },
            { id: 'h5', text: '戊'.repeat(200) },
          ],
        },
      ],
      'huge',
    )

    const shellBytes = utf8ByteLength(
      JSON.stringify({
        ...snapshot,
        conversations: {
          huge: {
            ...snapshot.conversations.huge!,
            messages: [],
            messageOrder: ['h1', 'h2', 'h3', 'h4', 'h5'],
          },
        },
      }),
    )
    const twoMsgBytes = utf8ByteLength(
      JSON.stringify(snapshot.conversations.huge!.messages.slice(0, 2)),
    )
    const maxBytes = shellBytes + twoMsgBytes + 16

    const batches = buildConversationSaveBatches(snapshot, { maxBytes })
    expect(batches.length).toBeGreaterThanOrEqual(4)
    expect(Object.keys(batches[0]!.conversations)).toEqual(['small'])

    const hugeBatches = batches.slice(1)
    const collectedMessageIds: string[] = []
    for (const batch of hugeBatches) {
      expect(utf8ByteLength(JSON.stringify(batch))).toBeLessThanOrEqual(maxBytes)
      expect(Object.keys(batch.conversations)).toEqual(['huge'])
      const conv = batch.conversations.huge!
      expect(conv.title).toBe('会话 huge')
      expect(conv.messageOrder).toEqual(['h1', 'h2', 'h3', 'h4', 'h5'])
      expect(conv.messages.length).toBeGreaterThanOrEqual(1)
      expect(conv.messages.length).toBeLessThanOrEqual(2)
      collectedMessageIds.push(...conv.messages.map((msg) => msg.id))
      expect(batch.conversationOrder).toEqual(['small', 'huge'])
      expect(batch.activeConversationId).toBe('huge')
    }
    expect(collectedMessageIds).toEqual(['h1', 'h2', 'h3', 'h4', 'h5'])
  })

  it('单条消息本身超过批上限时单独成批，不与前后消息混批', () => {
    const snapshot = makeSnapshot([
      {
        id: 'conv',
        messages: [
          { id: 'm1', text: '普通前消息' },
          { id: 'm2', text: '超限单条消息'.repeat(300) },
          { id: 'm3', text: '普通后消息' },
        ],
      },
    ])

    const shellBytes = utf8ByteLength(
      JSON.stringify({
        ...snapshot,
        conversations: {
          conv: {
            ...snapshot.conversations.conv!,
            messages: [],
            messageOrder: ['m1', 'm2', 'm3'],
          },
        },
      }),
    )
    const maxBytes = shellBytes + 300

    const batches = buildConversationSaveBatches(snapshot, { maxBytes })
    expect(batches).toHaveLength(3)
    expect(batches.map((batch) => batch.conversations.conv!.messages.map((m) => m.id))).toEqual([
      ['m1'],
      ['m2'],
      ['m3'],
    ])
    for (const batch of batches) {
      expect(batch.conversations.conv!.messageOrder).toEqual(['m1', 'm2', 'm3'])
    }
  })

  it('分批过程对每条消息最多只序列化一次', () => {
    const snapshot = makeSnapshot([
      {
        id: 'c1',
        messages: [
          { id: 'c1-m1', text: '一' },
          { id: 'c1-m2', text: '二' },
        ],
      },
      {
        id: 'c2',
        messages: [
          { id: 'c2-m1', text: '巨型消息'.repeat(150) },
          { id: 'c2-m2', text: '巨型消息'.repeat(150) },
          { id: 'c2-m3', text: '巨型消息'.repeat(150) },
        ],
      },
    ])

    const serializeSpies = new Map<string, ReturnType<typeof vi.fn>>()
    for (const conv of Object.values(snapshot.conversations)) {
      conv.messages = conv.messages.map((message) => {
        const clone = { ...message }
        const spy = vi.fn(() => clone)
        serializeSpies.set(message.id, spy)
        return { ...message, toJSON: spy }
      })
    }

    const batches = buildConversationSaveBatches(snapshot, { maxBytes: 2_600 })
    expect(batches.length).toBeGreaterThan(2)
    for (const [, spy] of serializeSpies) {
      expect(spy).toHaveBeenCalledTimes(1)
    }
  })
})

it('单条超预算增量保留完整顺序且不重发已确认的历史', () => {
  const snapshot = makeSnapshot([
    {
      id: 'a',
      messages: [
        { id: 'old', text: 'history' },
        { id: 'new', text: 'x'.repeat(8192) },
      ],
    },
  ])
  const conversation = snapshot.conversations.a!
  markConversationDelta(conversation, conversation.messages, () => [conversation.messages[0]!])
  const batches = buildConversationSaveBatches(snapshot, { maxBytes: 4096 }, true)
  expect(batches).toHaveLength(1)
  expect(batches[0]!.conversations.a).toMatchObject({
    messageDelta: true,
    messageOrder: ['old', 'new'],
    messages: [conversation.messages[1]],
  })
  const replay = buildConversationSaveBatches(snapshot, { maxBytes: 4096 }, false)
  expect(replay.flatMap((batch) => batch.conversations.a!.messages)).toEqual(conversation.messages)
})

it.each([{ maxBytes: 4000 }, { maxNodes: 10 }])(
  'splits only changed messages and retains all omitted IDs with %o',
  (limits) => {
    const snapshot = makeSnapshot([
      { id: 'chat', messages: ['old', 'x', 'y'].map((id) => ({ id, text: id.repeat(5000) })) },
    ])
    const chat = snapshot.conversations.chat!
    markConversationDelta(chat, chat.messages, () => chat.messages.slice(0, 1))
    const full = vi.fn()
    const batches = buildConversationSaveBatches(snapshot, limits, true, full)
    expect(full).not.toHaveBeenCalled()
    expect(batches).toHaveLength(2)
    expect(batches.flatMap((b) => b.conversations.chat!.messages.map((m) => m.id))).toEqual([
      'x',
      'y',
    ])
    for (const batch of batches)
      expect(batch.conversations.chat).toMatchObject({
        messageDelta: true,
        messageOrder: ['old', 'x', 'y'],
      })
  },
)

it.each([
  ['duplicate-id', 'first'],
  ['invalid-id', ''],
  ['no-baseline', 'next'],
] as const)('reports %s and preserves every message', (reason, id) => {
  const snapshot = makeSnapshot([
    {
      id: 'chat',
      messages: [
        { id: 'first', text: 'one' },
        { id, text: 'two' },
      ],
    },
  ])
  const chat = snapshot.conversations.chat!
  markConversationDelta(chat, chat.messages, () =>
    reason === 'no-baseline' ? undefined : [chat.messages[0]!],
  )
  const full = vi.fn()
  const batches = buildConversationSaveBatches(snapshot, { maxBytes: 1 }, true, full)
  expect(full).toHaveBeenCalledExactlyOnceWith(reason)
  expect(batches.flatMap((b) => b.conversations.chat!.messages)).toEqual(chat.messages)
})
