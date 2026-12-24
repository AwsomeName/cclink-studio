import { it, expect } from 'vitest'
import { switchProductComposer, productMessage } from './product-composer'
import { createAgentConversationState } from './conversation-state'
import {
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'

it('isolates ordinary, object and round drafts across a conversation save and restore', () => {
  const workspaceRef = { kind: 'local' as const, path: '/workspace' }
  const c = createAgentConversationState('chat', { workspaceRef, input: '普通会话' })
  const a = {
    key: 'privateKey-A',
    name: '阅读页',
    path: 'product/收藏/screens/阅读页.yaml',
    round: 'r1',
    target: 'screen-a',
  }
  const b = { ...a, key: 'privateKey-B', round: 'r2' }
  const first = { ...switchProductComposer(c, a), input: '阅读草稿' }
  const sent = productMessage(first.input, first.productContext)
  const second = switchProductComposer(first, b)
  expect(second.input).toBe('')
  second.input = '第二轮'
  const normal = switchProductComposer(second)
  expect(normal.input).toBe('普通会话')
  expect(switchProductComposer(normal, a).input).toBe('阅读草稿')
  expect(sent).toContain('screen-a')
  expect(sent).toContain('r1')
  expect(sent).not.toContain('privateKey')
  const saved = buildAgentConversationWorkspaceSnapshot(
    { activeConversationId: 'chat', conversationOrder: ['chat'], conversations: { chat: second } },
    workspaceRef.path,
  )
  const restored = normalizeConversationSnapshot(JSON.parse(JSON.stringify(saved)), workspaceRef)!
    .conversations.chat
  expect(restored.productContext).toBeUndefined()
  expect(restored.input).toBe('普通会话')
  expect(switchProductComposer(restored, b).input).toBe('第二轮')
  expect(
    switchProductComposer(restored, { ...a, path: 'product/改名/screens/阅读页.yaml' }).input,
  ).toBe('阅读草稿')
})
