// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../stores/agent-store'
import { CodexRecoveryDialog } from './codex-recovery-dialog'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const item = {
  source: 'studio',
  totalTurns: 4,
  threadId: 't1',
  conversationId: null,
  title: '支付重构',
  kind: 'append',
  missingTurns: 3,
  lastAt: 1,
  preselected: true,
  note: '补进原会话',
}
const message = (id: string, text: string) => ({
  id,
  role: 'user',
  content: [{ type: 'text', text }],
  timestamp: 1,
})

describe('CodexRecoveryDialog', () => {
  let root: Root
  const scan = vi.fn()
  const apply = vi.fn()
  const get = vi.fn()
  const render = async (onClose = vi.fn()) => {
    await act(async () =>
      root.render(<CodexRecoveryDialog workspacePath="/w/a" onClose={onClose} />),
    )
    return onClose
  }
  const button = (text: string) =>
    [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(text))!

  beforeEach(() => {
    vi.stubGlobal('React', React)
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    ;[scan, apply, get].forEach((mock) => mock.mockReset())
    Object.assign(window, {
      cclinkStudio: {
        codexRecovery: { scan, apply },
        workspaceState: { get, setSection: vi.fn(async () => ({ success: true })) },
      },
    })
  })
  afterEach(() => {
    act(() => root.unmount())
    document.body.innerHTML = ''
  })

  it('preselects suggested rows, keeps running ones locked, and shows the recovered conversation', async () => {
    scan.mockResolvedValue({
      success: true,
      value: {
        items: [
          item,
          { ...item, threadId: 't2', title: '运行中的', preselected: false, busy: true },
        ],
        failedFiles: 0,
      },
    })
    apply.mockResolvedValue({
      success: true,
      value: [
        {
          threadId: 't1',
          ok: true,
          status: 'recovered',
          conversationId: 'c1',
          recoveredTurns: 3,
          message: '已导入 3 轮对话',
        },
      ],
    })
    get.mockResolvedValue({
      sections: {
        agentConversations: {
          schemaVersion: 2,
          conversations: {
            c1: {
              id: 'c1',
              title: '支付重构',
              messages: [message('m1', '补回的内容')],
              updatedAt: 2,
            },
            other: { id: 'other', title: '别的', messages: [], updatedAt: 2 },
          },
          conversationOrder: ['c1', 'other'],
          activeConversationId: 'c1',
        },
      },
    })
    const before = useAgentStore.getState()
    await render()
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input')]
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, false],
      [false, true],
    ])
    await act(async () => button('导入（1）').click())
    expect(apply).toHaveBeenCalledWith('/w/a', null, ['t1'])
    expect(document.body.textContent).toContain('已导入 3 轮对话')
    const after = useAgentStore.getState()
    expect(after.conversations.c1?.messages).toHaveLength(1)
    expect(after.conversations.c1?.runtime.workspaceRef).toEqual({ kind: 'local', path: '/w/a' })
    expect(after.conversations.other).toBeUndefined()
    expect(after.activeConversationId).toBe(before.activeConversationId)
  })

  it('groups sources, hides empty groups and leaves external sessions unchecked', async () => {
    scan.mockResolvedValue({
      success: true,
      value: {
        items: ['claude', 'codex'].map((source) => ({
          ...item,
          source,
          threadId: source,
          preselected: false,
        })),
        hiddenCount: 3,
        failedFiles: 0,
      },
    })
    await render()
    expect([...document.querySelectorAll('strong')].map((el) => el.textContent)).toEqual([
      'Codex',
      'Claude',
    ])
    expect(document.body.textContent).toContain('已隐藏 3 条')
    expect(button('导入（0）').disabled).toBe(true)
  })

  it('explains an empty result and a failed scan', async () => {
    scan.mockResolvedValueOnce({
      success: true,
      value: { items: [], failedFiles: 0, message: '没有可导入的会话' },
    })
    await render()
    expect(document.body.textContent).toContain('没有可导入的会话')
    expect(button('导入')).toBeUndefined()
    act(() => root.unmount())
    root = createRoot(document.body.appendChild(document.createElement('div')))
    scan.mockResolvedValueOnce({ success: false, error: '只能导入当前项目的会话' })
    await render()
    expect(document.querySelector('[role=alert]')?.textContent).toBe('只能导入当前项目的会话')
  })
})
