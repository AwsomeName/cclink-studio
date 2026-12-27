import { realpath } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { parseAgentConfirmationRequest } from '../../../../shared/ipc/agent'
import type { ReminderStore } from '../../../scheduled-task/reminder-store'
import { ReminderToolModule } from './index'

it('keeps long Markdown approvals readable by the real preload parser', () => {
  const tool = new ReminderToolModule(
    {} as ReminderStore,
    async () => undefined,
    () => null,
  )
  const raw = '| water | 每天 10:25 | 喝水 |\n' + '保留原文和备注。'.repeat(180)
  const policy = tool.getExecutionPolicy('reminder_save', { file: '作息.reminder.md', raw })
  const approval = parseAgentConfirmationRequest({
    id: 'test',
    toolName: 'reminder_save',
    riskLevel: 'write',
    summary: policy?.summary,
    allowAlways: false,
  })
  expect(
    approval?.summary
      .slice(2)
      .map((row) => row.value)
      .join(''),
  ).toBe(raw)
})

const moduleUnderTest = new ReminderToolModule(
  {} as ReminderStore,
  async () => undefined,
  () => null,
)
function approval(params: Record<string, unknown>) {
  return {
    id: 'test',
    toolName: 'reminder_save',
    riskLevel: 'write',
    allowAlways: false,
    summary: moduleUnderTest.getExecutionPolicy('reminder_save', params)?.summary ?? [],
  }
}
it('shows the entire proposed Markdown including the final change at the document limit', () => {
  const raw = 'x'.repeat(65530) + '04:00\n'
  const msg = approval({ file: '作息.reminder.md', raw })
  const parsed = parseAgentConfirmationRequest(msg)
  expect(
    parsed?.summary
      .slice(2)
      .map((row) => row.value)
      .join('') === raw,
  ).toBe(true)
  expect(parseAgentConfirmationRequest({ ...msg, toolName: 'other' })).toBeNull()
  expect(parseAgentConfirmationRequest({ ...msg, allowAlways: true })).toBeNull()
  expect(
    parseAgentConfirmationRequest({
      ...msg,
      summary: [...msg.summary, { label: 'extra', value: 'x' }],
    }),
  ).toBeNull()
  expect(() => approval({ file: '作息.reminder.md', raw: raw + 'x' })).toThrow()
})
it('identifies the actual task even for two same-name tasks', () => {
  const params = { title: '周报', rows: [{ id: 'a', rule: '周报 · 运行成功', text: '完成' }] }
  for (const taskId of ['weekly-a', 'weekly-b']) {
    const message = approval({ ...params, taskId })
    expect(parseAgentConfirmationRequest(message)?.summary).toContainEqual(
      expect.objectContaining({ value: taskId }),
    )
  }
})

it('reads reminders by project membership even with a separate execution root', async () => {
  const root = await realpath(process.cwd())
  const command = vi.fn(async () => ({ ok: true, items: [] }))
  const tool = new ReminderToolModule(
    { command } as unknown as ReminderStore,
    async () => undefined,
    () => null,
  )
  await tool.execute(
    'reminder_list',
    { scope: 'project' },
    {
      conversationId: 'agent-1-child',
      agentRunId: 'run',
      agentBackend: 'codex',
      workspaceKey: root,
      trustedWorkspace: {
        kind: 'local',
        workspaceKey: root,
        rootPath: '/not-a-project',
        execution: 'session-worktree',
      },
    },
  )
  expect(command).toHaveBeenCalledWith({ action: 'list', scope: root }, true)
})
