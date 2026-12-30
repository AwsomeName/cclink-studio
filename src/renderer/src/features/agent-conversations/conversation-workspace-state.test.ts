import { describe, expect, it } from 'vitest'
import { buildAgentSendPayload } from './payload'
import { createAgentConversationState } from './conversation-state'
import {
  type AgentConversationCollection,
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'

describe('Agent conversation runtime migration', () => {
  it('drops retired settings while retaining messages, configuration revision and Skills', () => {
    const conversation = createAgentConversationState('legacy')
    const skills = [{ skillId: 'grill-me', version: 1 }]
    const config = { ...conversation.configuration, revision: 3 }
    const snapshot = normalizeConversationSnapshot({
      conversations: {
        legacy: {
          ...conversation,
          profileRef: { profileId: 'gone' },
          configurationEvents: [{}],
          configuration: { ...config, roleRef: { roleId: 'missing', version: 2 } },
          mountedSkills: skills,
          messages: [
            { role: 'user', id: 'm', content: [{ type: 'text', text: '历史' }], timestamp: 1 },
          ],
        },
      },
      conversationOrder: ['legacy'],
      activeConversationId: 'legacy',
    })
    const restored = snapshot!.conversations.legacy
    expect(restored.messages[0].rawText).toBe('历史')
    expect(restored).not.toHaveProperty('profileRef')
    expect(restored).not.toHaveProperty('configurationEvents')
    expect(restored.configuration).toEqual(config)
    expect(buildAgentSendPayload('继续', restored)).toMatchObject({ configuration: config, skills })
  })

  it('retains provenance in a partial save and reload without resuming the source', () => {
    const c = createAgentConversationState('imported')
    c.messages = [
      {
        role: 'user',
        id: 'codex-t-user',
        content: [{ type: 'text', text: '之前的问题' }],
        rawText: '之前的问题',
        timestamp: 1,
      },
    ]
    c.importedFrom = { source: 'claude', sessionId: 'external', lastTurnId: 't' }
    const snapshot = buildAgentConversationWorkspaceSnapshot(
      {
        conversations: { imported: c },
        conversationOrder: ['imported'],
        activeConversationId: 'imported',
      },
      null,
      { includeConversationIds: new Set(['imported']) },
    )
    const restored = normalizeConversationSnapshot(JSON.parse(JSON.stringify(snapshot)))
      ?.conversations.imported
    expect(restored).toMatchObject({ importedFrom: c.importedFrom, sessionId: null })
    expect(buildAgentSendPayload('继续', restored)).toMatchObject({
      sessionId: null,
      continuity: { recentMessages: [{ role: 'user', text: '之前的问题' }] },
    })
  })
  it('persists sent image references without image bytes and restores those references', () => {
    const conversation = createAgentConversationState('image-thread')
    conversation.messages = [
      {
        id: 'user-1',
        role: 'user',
        content: [{ type: 'text', text: '查看图片' }],
        rawText: '查看图片',
        timestamp: 1,
        resources: [
          {
            id: 'image-1',
            kind: 'image',
            label: 'screen.png',
            previewDataUrl: 'data:image/png;base64,AQID',
            ref: { type: 'image', imageAssetId: `${'a'.repeat(64)}.png` },
          },
        ],
      },
    ]
    const snapshot = buildAgentConversationWorkspaceSnapshot(
      {
        conversations: { [conversation.id]: conversation },
        conversationOrder: [conversation.id],
        activeConversationId: conversation.id,
      },
      null,
    )
    expect(JSON.stringify(snapshot)).not.toContain('AQID')
    expect(conversation.messages[0].resources?.[0].previewDataUrl).toBe(
      'data:image/png;base64,AQID',
    )
    const restored = normalizeConversationSnapshot(snapshot)?.conversations[conversation.id]
    expect(restored?.messages[0].resources?.[0].ref.imageAssetId).toBe(`${'a'.repeat(64)}.png`)
    expect(restored?.messages[0].resources?.[0]).not.toHaveProperty('previewDataUrl')
  })
  it('loads an old Thread without runtimeBinding as Claude Code', () => {
    const conversation = createAgentConversationState('legacy-thread')
    delete conversation.runtimeBinding

    const snapshot = normalizeConversationSnapshot({
      conversations: { [conversation.id]: conversation },
      conversationOrder: [conversation.id],
      activeConversationId: conversation.id,
    })

    expect(snapshot?.conversations['legacy-thread'].runtimeBinding).toEqual({
      kind: 'claude-code',
    })
  })

  it('omits derivable rawText and restores it from text and thinking blocks in order', () => {
    const conversation = createAgentConversationState('projected-thread')
    conversation.messages = [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先分析' },
          { type: 'tool_use', id: 'tool-1', name: 'inspect', input: { path: 'safe' } },
          { type: 'text', text: '再回答' },
        ],
        rawText: '先分析再回答',
        timestamp: 1,
      },
    ]
    const persisted = buildAgentConversationWorkspaceSnapshot(
      {
        conversations: { [conversation.id]: conversation },
        conversationOrder: [conversation.id],
        activeConversationId: conversation.id,
      },
      null,
    )

    expect(persisted.schemaVersion).toBe(2)
    expect(persisted.conversations[conversation.id].messages[0]).not.toHaveProperty('rawText')

    const restored = normalizeConversationSnapshot(persisted)
    expect(restored?.conversations[conversation.id].messages[0].rawText).toBe('先分析再回答')
  })

  it('keeps rawText when it cannot be reconstructed exactly', () => {
    const conversation = createAgentConversationState('non-derivable-thread')
    conversation.messages = [
      {
        id: 'system-1',
        role: 'system',
        content: [{ type: 'text', text: 'visible' }],
        rawText: 'legacy-different-value',
        timestamp: 1,
      },
    ]

    const persisted = buildAgentConversationWorkspaceSnapshot(
      {
        conversations: { [conversation.id]: conversation },
        conversationOrder: [conversation.id],
        activeConversationId: conversation.id,
      },
      null,
    )

    expect(persisted.conversations[conversation.id].messages[0].rawText).toBe(
      'legacy-different-value',
    )
  })

  it('moves a lossless duplicate-heavy snapshot from above 32 MiB to below the limit', () => {
    const conversation = createAgentConversationState('large-thread')
    const text = '会'.repeat(6 * 1024 * 1024)
    conversation.messages = [
      {
        id: 'assistant-large',
        role: 'assistant',
        content: [{ type: 'thinking', thinking: text }],
        rawText: text,
        timestamp: 1,
      },
    ]
    const state = {
      conversations: { [conversation.id]: conversation },
      conversationOrder: [conversation.id],
      activeConversationId: conversation.id,
    }

    const legacyBytes = new TextEncoder().encode(JSON.stringify(state)).byteLength
    const persisted = buildAgentConversationWorkspaceSnapshot(state, null)
    const projectedBytes = new TextEncoder().encode(JSON.stringify(persisted)).byteLength

    expect(legacyBytes).toBeGreaterThan(32 * 1024 * 1024)
    expect(projectedBytes).toBeLessThan(32 * 1024 * 1024)
    expect(
      normalizeConversationSnapshot(persisted)?.conversations[conversation.id].messages[0],
    ).toMatchObject({ rawText: text })
  })
})

describe('Bot dispatch records', () => {
  const plan = JSON.stringify({ goal: '对比两款开源核', plan: { notes: 'p'.repeat(150_000) } })
  const dispatch = '〔Bot 派工〕\n你是本事务 Owner。\n' + plan + '\n只输出 JSON 对象。'
  function snapshotWith(id: string) {
    const conversation = createAgentConversationState(id)
    conversation.messages = [
      {
        id: 'user-1',
        role: 'user',
        content: [{ type: 'text', text: dispatch }],
        rawText: dispatch,
        timestamp: 1,
      },
    ]
    return {
      conversations: { [id]: conversation },
      conversationOrder: [id],
      activeConversationId: id,
    }
  }

  it('compacts a saved Bot dispatch on restore so the next save is small', () => {
    const restored = normalizeConversationSnapshot(snapshotWith('owner-affair-1-main'))!
    const message = restored.conversations['owner-affair-1-main'].messages[0]
    expect(message.rawText).toBe((message.content[0] as { text: string }).text)
    expect(message.rawText).toContain('交办目标：对比两款开源核')
    expect(message.rawText).not.toContain('pppppppp')
    const saved = JSON.stringify(buildAgentConversationWorkspaceSnapshot(restored, null))
    expect(saved.length).toBeLessThan(5_000)
  })

  it('leaves long user messages in ordinary conversations untouched', () => {
    const restored = normalizeConversationSnapshot(snapshotWith('thread-1'))!
    expect(restored.conversations['thread-1'].messages[0].rawText).toBe(dispatch)
  })
})

it('keeps a legacy global terminal selection mounted across two saves without persisting text', () => {
  const id = 'agent-global'
  const item = {
    id: 't',
    kind: 'terminal' as const,
    label: 'shell',
    ref: { type: 'terminal' as const, selectedText: 'selected', tabId: 'terminal-1' },
  }
  const chat = createAgentConversationState(id, {
    workspaceRef: { kind: 'global' },
    input: 'private',
    mountedResources: [item],
  })
  let state: AgentConversationCollection = {
    conversations: { [id]: chat },
    conversationOrder: [id],
    activeConversationId: id,
  }
  for (let i = 0; i < 2; i++) {
    const snapshot = buildAgentConversationWorkspaceSnapshot(state, null)
    expect(snapshot.conversations[id].input).toBe('')
    state = normalizeConversationSnapshot(JSON.parse(JSON.stringify(snapshot)))!
    const restored = state.conversations[id]
    expect(restored.input).toBe('')
    expect(restored.mountedResources).toEqual([item])
    expect(buildAgentSendPayload('send', restored).resources).toEqual([item])
  }
})
