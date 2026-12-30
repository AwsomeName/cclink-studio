import { it, expect } from 'vitest'
import { switchProductComposer, productMessage, queuedEditBlock } from './product-composer'
import {
  messageSummary,
  parseMessageParts,
  parseProductMessage,
  userCopyText,
  withMessageParts,
} from '@shared/message-parts'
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

it('parks one-shot files and images with the correct draft without serializing hidden attachments', () => {
  const workspaceRef = { kind: 'local' as const, path: '/workspace' }
  const chat = createAgentConversationState('chat', { workspaceRef })
  const file = {
    id: 'base',
    kind: 'file' as const,
    label: 'shared',
    ref: { type: 'file' as const, path: '/workspace/shared' },
  }
  const image = {
    id: 'i',
    name: 'temp.png',
    data: 'AQID',
    mediaType: 'image/png' as const,
    size: 3,
  }
  const a = { key: 'a', target: 'a', name: '阅读页', path: 'product/a', round: null }
  const b = { ...a, key: 'b', target: 'b' }
  chat.mountedResources = [file]
  chat.pendingImages = [image]
  const reading = switchProductComposer(chat, a)
  expect(reading.pendingImages).toEqual([])
  const attachment = { ...file, id: 'once', label: 'once', messageOnly: true as const }
  reading.mountedResources = [file, attachment]
  reading.pendingImages = [{ ...image, id: 'reading' }]
  const list = switchProductComposer(reading, b)
  expect(list.mountedResources).toEqual([file])
  expect(list.pendingImages).toEqual([])
  const resumed = switchProductComposer(list, a)
  expect(resumed.mountedResources).toEqual([file, attachment])
  expect(resumed.pendingImages?.[0]?.id).toBe('reading')
  expect(switchProductComposer(resumed).pendingImages).toEqual([image])
  const saved = JSON.stringify(
    buildAgentConversationWorkspaceSnapshot(
      { activeConversationId: 'chat', conversationOrder: ['chat'], conversations: { chat: list } },
      workspaceRef.path,
    ),
  )
  expect(saved).not.toMatch(/AQID|productAttachments|once"/)
})

it('keeps the target of a sent message apart from its text, title and attachments', () => {
  const context = {
    key: 'k',
    name: '阅读页',
    path: 'product/阅读页.yaml',
    round: 'r1',
    target: 'a',
  }
  const log = { id: 1, text: 'x\n'.repeat(60) }
  const sent = productMessage(withMessageParts({ body: '看一下', refs: [], files: [log] }), context)
  expect(sent).toContain('product/阅读页.yaml')
  // The attachment is still an attachment, not text spilled into the message.
  expect(parseMessageParts(sent).files).toEqual([log])
  const { text, target } = parseProductMessage(sent)
  expect(parseMessageParts(text)).toEqual({ refs: [], body: '看一下', files: [log] })
  expect(target).toEqual({ name: '阅读页', path: 'product/阅读页.yaml', round: 'r1', target: 'a' })
  expect(messageSummary(sent)).toBe('看一下')
  expect(userCopyText(sent)).toBe('看一下\n\n' + log.text)
  // A recalled message is retargeted, never given a second object.
  const again = productMessage(sent, { ...context, name: '列表', target: 'b', round: null })
  expect(parseProductMessage(again)).toMatchObject({ text, target: { name: '列表', target: 'b' } })
  expect(again).not.toContain('阅读页.yaml"' + ',"round":"r1"')
  const typed = '〔App 开发 · 当前讨论对象，仅供定位〕{"name":1}'
  expect(parseProductMessage(typed)).toEqual({ text: typed, target: null })
  const attachmentOnly = productMessage(
    withMessageParts({ body: '', refs: [], files: [log] }),
    context,
  )
  expect(parseMessageParts(parseProductMessage(attachmentOnly).text)).toEqual({
    refs: [],
    body: '',
    files: [log],
  })
})

it('returns a waiting message only to the object and round it was written for', () => {
  const a = { key: 'a1', name: '阅读页', path: 'product/a', round: 'r1', target: 'a' }
  const queued = productMessage('稍后处理', a)
  expect(queuedEditBlock(queued, { ...a, path: 'product/moved' })).toBeNull()
  expect(queuedEditBlock(queued, { ...a, round: 'r2' })).toContain('阅读页 · r1')
  expect(queuedEditBlock(queued)).toContain('阅读页')
  expect(queuedEditBlock('普通消息', a)).toContain('普通会话')
  expect(queuedEditBlock('普通消息')).toBeNull()
})

it('keeps explicit next-message resources across page, round and ordinary draft switches', () => {
  const chat = createAgentConversationState('chat', {
    workspaceRef: { kind: 'local', path: '/ws' },
  })
  const page = { key: 'a', target: 'a', path: 'product/a', name: 'a', round: null }
  const a = switchProductComposer(chat, page)
  const shared = {
    kind: 'product-node' as const,
    id: 'ref',
    label: '引用',
    lifetime: 'next-message' as const,
    ref: { type: 'product-node' as const },
  }
  const once = {
    kind: 'file' as const,
    id: 'one',
    label: '单页',
    messageOnly: true as const,
    ref: { type: 'file' as const },
  }
  a.mountedResources = [once, shared]
  const b = switchProductComposer(a, { ...page, key: 'b', round: 'R2' })
  expect(b.mountedResources).toEqual([shared])
  expect(switchProductComposer(b).mountedResources).toEqual([shared])
  expect(switchProductComposer(b, page).mountedResources).toEqual([shared, once])
  expect(switchProductComposer({ ...b, mountedResources: [] }, page).mountedResources).toEqual([
    once,
  ])
})
