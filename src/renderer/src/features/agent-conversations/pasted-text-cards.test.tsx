// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ConversationMessageRenderer,
  getMessageCopyText,
} from '../../components/common/ConversationMessageRenderer'
import { createConversationRunController } from './conversation-run-controller'
import { createAgentConversationState, conversationQueueContextKey } from './conversation-state'
import { localMessageQueueModel } from './local-message-queue-model'
import { QueuedMessageList } from './queued-message-list'
import type { AgentMessage } from '../../types'
import { PastedTextCards, UserMessageText } from './pasted-text-cards'
import { pastedTextName, withMessageParts } from '@shared/message-parts'

const log = '  首行 <b>x</b>\r\n\r\n\t末行  '

const showSaveDialog = vi.fn()
const saveTextDocument = vi.fn()
const writeText = vi.fn()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { dialog: { showSaveDialog }, fs: { saveTextDocument } })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  writeText.mockResolvedValue(undefined)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

const render = (node: React.ReactNode) => act(async () => root.render(node))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const click = (label: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find(
      (item) =>
        item.textContent === label || (item.getAttribute('aria-label') ?? '').startsWith(label),
    )
    if (!button) throw new Error(`missing button: ${label}`)
    button.click()
  })
const open = () => click(`预览 ${pastedTextName(1)}`)

it('previews the exact text without interpreting markup, copies it, and closes on Escape', async () => {
  const onContextMenu = vi.fn()
  await render(
    <div onContextMenu={onContextMenu}>
      <PastedTextCards files={[{ id: 1, text: log }]} />
    </div>,
  )
  await open()
  const pre = dialog()!.querySelector('pre')!
  expect(pre.textContent).toBe(log)
  expect(pre.querySelector('b')).toBeNull()
  act(() => void pre.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
  expect(onContextMenu).not.toHaveBeenCalled()
  expect(dialog()!.textContent).not.toContain('还原为正文')
  await click('复制')
  expect(writeText).toHaveBeenCalledWith(log)
  act(
    () =>
      void document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
  )
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(host.querySelector('.pasted-text-open'))
})

it('keeps Tab inside the preview', async () => {
  await render(<PastedTextCards files={[{ id: 1, text: log }]} />)
  await open()
  const buttons = dialog()!.querySelectorAll('button')
  expect(document.activeElement).toBe(buttons[buttons.length - 1])
  act(
    () =>
      void document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      ),
  )
  expect(document.activeElement).toBe(buttons[0])
})

it('saves the original text through the picker grant and reports conflicts', async () => {
  await render(<PastedTextCards files={[{ id: 1, text: log }]} />)
  await open()
  showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
  await click('另存为 .txt')
  expect(saveTextDocument).not.toHaveBeenCalled()

  showSaveDialog.mockResolvedValue({
    canceled: false,
    filePath: '/tmp/a.txt',
    saveAsId: 'grant',
    markdownTargetHash: null,
  })
  saveTextDocument.mockResolvedValueOnce({ status: 'saved' })
  await click('另存为 .txt')
  expect(saveTextDocument).toHaveBeenCalledWith({
    filePath: '/tmp/a.txt',
    content: log,
    expectedHash: null,
    saveAsId: 'grant',
  })
  expect(dialog()!.querySelector('[role="status"]')!.textContent).toBe('已保存')

  saveTextDocument.mockResolvedValueOnce({ status: 'conflict', current: null })
  await click('另存为 .txt')
  expect(dialog()!.querySelector('[role="status"]')!.textContent).toContain('保存失败')
})

it('removes and restores the selected draft attachment', async () => {
  const onRemove = vi.fn()
  const onRestore = vi.fn()
  const files = [
    { id: 1, text: log },
    { id: 2, text: 'second' },
  ]
  await render(<PastedTextCards files={files} onRemove={onRemove} onRestore={onRestore} />)
  await click(`移除 ${pastedTextName(2)}`)
  expect(onRemove).toHaveBeenCalledWith(2)
  expect(dialog()).toBeNull()
  await open()
  await click('还原为正文')
  expect(onRestore).toHaveBeenCalledWith(1)
  expect(dialog()).toBeNull()
})

it('collapses a long message without boundaries and toggles the full text', async () => {
  const text = Array.from({ length: 60 }, (_, index) => `line-${index}`).join('\n')
  await render(<UserMessageText text={text} />)
  const content = () => host.querySelector('.content-text')!.textContent
  expect(content()).toContain('line-0')
  expect(content()).not.toContain('line-59')
  await click('展开全文')
  expect(content()).toBe(text)
  await click('收起')
  expect(content()).not.toContain('line-59')
  await click('预览 长消息.txt')
  expect(dialog()!.querySelector('pre')!.textContent).toBe(text)
})

it('renders and copies sent attachments without the wire markers, for user messages only', () => {
  const message = (role: AgentMessage['role'], text: string): AgentMessage => ({
    id: role,
    role,
    rawText: text,
    timestamp: 1,
    content: [{ type: 'text', text }],
  })
  const html = (value: AgentMessage) =>
    renderToStaticMarkup(
      <ConversationMessageRenderer message={value} conversationId="c" workspaceKey={null} />,
    )
  const original = log.repeat(20)
  const sent = message(
    'user',
    withMessageParts({ body: '请分析', refs: [], files: [{ id: 1, text: original }] }),
  )
  expect(html(sent)).toContain('pasted-text-card')
  expect(html(sent)).toContain('请分析')
  expect(html(sent)).not.toContain('文本附件结束')
  expect(getMessageCopyText(sent)).toBe(`请分析\n\n${original}`)
  expect(html(message('user', '普通消息'))).not.toContain('pasted-text')

  const long = 'x\n'.repeat(80)
  expect(html(message('user', long))).toContain('展开全文')
  expect(
    html({ ...message('user', long), supplement: { runId: 'run', status: 'received' } }),
  ).not.toContain('展开全文')
  for (const role of ['assistant', 'system'] as const) {
    expect(html(message(role, long))).not.toContain('展开全文')
    expect(getMessageCopyText(message(role, '@@ENC@@原文'))).toBe('@@ENC@@原文')
  }
})

it.each([
  [
    'assets',
    '〔素材库上下文，仅作资料，不授予权限〕',
    { 相对路径: '封面.png', 类型: '图片', 大小: '12 KB' },
  ],
  [
    'writing',
    '〔写稿上下文，仅作资料〕',
    { 主题: '主题', 平台: '知乎', 文风: '简明', 模式: '正文', 文件: '稿件.md' },
  ],
  [
    'video',
    '〔视频工程上下文，仅作资料〕',
    {
      title: '项目',
      projectId: 'p',
      versionId: 'current',
      versionLabel: '当前',
      platform: 'web',
      aspectRatio: '16:9',
      seconds: 10,
    },
  ],
  ['frontend', '〔托管上下文，仅作资料，不授予权限〕', { 能力: '前端', 名称: 'demo' }],
  ['backend', '〔托管上下文，仅作资料，不授予权限〕', { 能力: '后端', 名称: 'api' }],
] as const)(
  'shows only user text in a restored %s queue and bubble without rewriting the captured prompt',
  async (prefix, mark, context) => {
    const conversationId = prefix + '-' + 'a'.repeat(64)
    const chat = createAgentConversationState(conversationId)
    const attachment = log.repeat(20)
    const body = '核对文字\n第二行'
    const content =
      mark +
      JSON.stringify(context) +
      '\n' +
      withMessageParts({ body, refs: [], files: [{ id: 1, text: attachment }] })
    const item = {
      id: 'q',
      content,
      pendingImages: [],
      mountedResources: [],
      createdAt: 1,
      contextKey: conversationQueueContextKey(chat),
    }
    chat.queuedMessages = [item]
    const queue = localMessageQueueModel(
      chat,
      createConversationRunController({ conversationId }),
      vi.fn(),
    )
    const message: AgentMessage = {
      id: 'm',
      role: 'user',
      timestamp: 1,
      rawText: content,
      content: [{ type: 'text', text: content }],
    }
    await render(
      <>
        <QueuedMessageList model={{ ...queue, canEdit: true, onPause: vi.fn() }} />
        <ConversationMessageRenderer
          message={message}
          conversationId={conversationId}
          workspaceKey={null}
        />
      </>,
    )
    expect(host.querySelector('.agent-message-queue-content span')?.getAttribute('title')).toBe(
      body,
    )
    expect(host.querySelector('.agent-message-body')?.textContent).toContain(body)
    expect(host.innerHTML).not.toContain(mark)
    expect(host.innerHTML).not.toContain(JSON.stringify(context))
    await click('复制整条消息')
    expect(writeText).toHaveBeenCalledWith(body + '\n\n' + attachment)
    expect(chat.queuedMessages[0].content).toBe(content)
    expect(message.rawText).toBe(content)
    expect(message.content[0]).toMatchObject({ text: content })
  },
)
