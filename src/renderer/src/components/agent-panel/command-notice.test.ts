import { it, expect, vi } from 'vitest'
import type { AgentMessage } from '../../types'
import { commandNotice } from './command-notice'
function result(reason: string): AgentMessage {
  return {
    id: 'msg',
    timestamp: 1,
    role: 'assistant',
    rawText: '',
    content: [
      {
        type: 'tool_use',
        id: 'cmd',
        name: 'workspace_command',
        input: { command: 'git fetch origin' },
      },
      {
        type: 'tool_result',
        tool_use_id: 'cmd',
        content: '命令审批 · auto · 500ms · ' + reason + '\nUNTRUSTED_TEXT',
        is_error: true,
      },
    ],
  }
}
it.each([
  ['USER_TIMEOUT', '重新申请'],
  ['NETWORK_RESTRICTED', '改查本地分支…'],
])('offers an editable request for %s', (reason, label) => {
  const draft = vi.fn()
  const [notice] = commandNotice([result(reason)], draft)
  expect(notice.actions?.[0].label).toBe(label)
  expect(draft).not.toHaveBeenCalled()
  notice.actions?.[0].onInvoke()
  expect(draft.mock.calls[0][0]).not.toContain('UNTRUSTED_TEXT')
})
it('does not suggest overriding a user denial or reusing a previous turn', () => {
  const denial = result('USER_DECLINED')
  expect(commandNotice([denial], vi.fn())[0].actions).toBeUndefined()
  expect(commandNotice([denial, { ...denial, role: 'user', content: [] }], vi.fn())).toEqual([])
})
it('uses the final outcome even when the reviewer mentions a previous denial', () => {
  const failure = result(
    'AI_NOT_APPROVED 前次 USER_DECLINED · USER_ALLOWED_ONCE · EXEC_FAILED 文件不存在 · 退出码 1',
  )
  expect(commandNotice([failure], vi.fn())[0].title).toBe('命令已获准，执行失败')
  const success = result(
    'AI_NOT_APPROVED 上次 USER_TIMEOUT · USER_ALLOWED_ONCE · EXEC_COMPLETED · 退出码 0',
  )
  const block = success.content[1]
  if (block.type === 'tool_result') block.is_error = false
  expect(commandNotice([success], vi.fn())).toEqual([])
})
it('reports a failed continuation and never suggests restarting the original process on timeout', () => {
  const draft = vi.fn()
  for (const status of ['EXEC_FAILED', 'USER_TIMEOUT']) {
    const message = result(status)
    const use = message.content[0]
    if (use.type === 'tool_use') use.name = 'workspace_process'
    const [notice] = commandNotice([message], draft)
    if (status === 'EXEC_FAILED') expect(notice.title).toContain('执行失败')
    else {
      expect(notice.title).toContain('进程操作未执行')
      notice.actions?.[0].onInvoke()
      expect(draft).toHaveBeenCalledWith(expect.stringContaining('不要重复启动'))
    }
  }
})
