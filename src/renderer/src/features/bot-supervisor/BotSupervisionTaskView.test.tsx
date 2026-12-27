// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type {
  BotProjectSnapshot,
  BotSupervisionDocument,
} from '@shared/bot-supervisor/bot-supervisor-types'
import { BotContext, useBotSupervisor } from './use-bot-supervisor'
import { BotSupervisionTaskView } from './BotSupervisionTaskView'
import { BotSupervisorSidebar } from './BotSupervisorSidebar'
import { HostBotTopbarEntry } from './HostBotTopbarEntry'
import { createAgentConversationState } from '../agent-conversations/conversation-state'
import { projectConversationGroups } from '../agent-conversations/project-conversations'

let root: Root, el: HTMLDivElement, model: BotProjectSnapshot
const workspace = { kind: 'local', path: '/project' } as const
const doc: BotSupervisionDocument = {
  id: 'task',
  scope: 'project',
  status: 'running',
  updated: '',
  source: '## 目标与约束\n核对数值\n<!-- bot:steps -->',
  verify_commands: ['node test.js'],
  steps: [
    {
      id: 'S1',
      kind: 'session',
      mode: 'worktree',
      description: '修改',
      done: false,
      target: 'worker',
      attempts: 1,
    },
  ],
  log: ['[S1] 已返回 exit=0'],
}
let notify: (e: { scope: 'project'; projectId: string }) => void
const off = vi.fn()
const api = {
  snapshot: vi.fn(async () => ({ success: true, data: model })),
  onChanged: vi.fn((fn) => {
    notify = fn
    return off
  }),
  command: vi.fn(async () => ({ success: true })),
  confirmTask: vi.fn(async () => ({ success: true })),
  diff: vi.fn(async () => ({
    success: true,
    data: { exitCodes: [0], files: [], patch: '+full diff', revision: 'exact' },
  })),
  merge: vi.fn(async () => ({ success: true })),
}
function Harness({
  refValue = workspace,
  scope = 'project',
}: {
  refValue?: WorkspaceRef
  scope?: 'project' | 'host'
}) {
  const value = useBotSupervisor(scope, refValue)
  return (
    <BotContext.Provider value={value}>
      <HostBotTopbarEntry />
      <BotSupervisorSidebar />
      <BotSupervisionTaskView />
    </BotContext.Provider>
  )
}
const click = async (name: string) =>
  act(async () => {
    const button = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === name)
    expect(button, name).toBeTruthy()
    button!.click()
  })
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { botSupervisor: api })
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  model = {
    projectId: 'project',
    enabled: true,
    stages: { task: 'monitoring' },
    sessions: [{ id: 'worker', managedBy: 'bot', taskId: 'task', stepId: 'S1', paused: false }],
    tasks: [{ file: 'task.bot.md', hash: 'version', readOnly: false, document: doc }],
    diagnostics: {
      scope: 'project',
      recentDecisions: [],
      enabledProjectKeys: [],
      issues: [],
      activeTaskIds: [],
    },
  }
})
afterEach(() => {
  act(() => root.unmount())
  el.remove()
  vi.unstubAllGlobals()
})
it('keeps host and remote views disconnected and explains the V2 entry', async () => {
  await act(async () => root.render(<Harness refValue={{ kind: 'remote' } as WorkspaceRef} />))
  expect(el.textContent).toContain('远程项目暂不支持')
  await act(async () => root.render(<Harness scope="host" />))
  expect(el.textContent).toContain('V2 即将推出')
  expect(api.snapshot).not.toHaveBeenCalled()
})
it('does not subscribe to a disabled project', async () => {
  model.enabled = false
  await act(async () => root.render(<Harness />))
  expect(api.onChanged).not.toHaveBeenCalled()
})
it('offers takeover of a blocked worker, shows file diagnostics and only offers rebuild for missing trees', async () => {
  model.stages = {}
  model.tasks = [
    {
      file: 'task.bot.md',
      hash: 'version',
      readOnly: false,
      document: { ...doc, status: 'blocked' },
    },
  ]
  model.diagnostics.issues = [
    { file: 'SOUL.md', code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE', line: 2, message: '疑似凭证' },
  ]
  await act(async () => root.render(<Harness />))
  expect(el.textContent).toContain('SOUL.md 第 2 行')
  await click('跳入接管')
  expect(api.command).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }))
  model = { ...model, sessions: [{ ...model.sessions[0], treeMissing: true }] }
  await act(async () => notify({ scope: 'project', projectId: 'project' }))
  expect(el.textContent).toContain('重建隔离目录并恢复')
  expect(el.textContent).not.toContain('跳入接管')
})
it('keeps retry available and requires confirmation before resetting the conflicted baseline', async () => {
  model.stages = {}
  model.tasks = [
    {
      file: 'task.bot.md',
      hash: 'conflict',
      readOnly: false,
      canResetBaseline: true,
      document: { ...doc, status: 'blocked', steps: [{ ...doc.steps[0], target: '' }] },
    },
  ]
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  await act(async () => root.render(<Harness />))
  expect(el.textContent).toContain('恢复督导')
  await click('以当前 HEAD 重设基线后继续')
  expect(api.command).not.toHaveBeenCalled()
  await click('以当前 HEAD 重设基线后继续')
  expect(api.command).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'reset_baseline', expectedHash: 'conflict', taskId: 'task' }),
  )
})
it('only monitors the selected project, pauses before takeover and removes subscriptions', async () => {
  await act(async () => root.render(<Harness />))
  expect(el.textContent).toContain('0 Token')
  expect(el.textContent).toContain('托管会话')
  const count = api.snapshot.mock.calls.length
  await act(async () => notify({ scope: 'project', projectId: 'other' }))
  expect(api.snapshot).toHaveBeenCalledTimes(count)
  await click('跳入接管')
  expect(api.command).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'pause', taskId: 'task', expectedHash: 'version' }),
  )
  model = { ...model, stages: { task: 'deciding' } }
  await act(async () => notify({ scope: 'project', projectId: 'project' }))
  expect(el.textContent).not.toContain('0 Token')
  expect(el.textContent).toContain('拐点决策中')
  await act(async () => root.render(<Harness scope="host" />))
  expect(off).toHaveBeenCalled()
})
it('requires explicit confirmation of the visible commands, never auto-starts', async () => {
  model.tasks = [
    {
      file: 'task.bot.md',
      hash: 'revision',
      readOnly: true,
      preview: doc,
      error: { code: 'PRIVILEGE_ESCALATION_BLOCKED', message: '待确认' },
    },
  ]
  await act(async () => root.render(<Harness />))
  expect(el.textContent).toContain('node test.js')
  await click('确认范围与命令')
  expect(api.confirmTask).toHaveBeenCalledWith(
    expect.objectContaining({ expectedHash: 'revision' }),
  )
  expect(api.command).not.toHaveBeenCalled()
})
it('shows the complete diff before submitting its exact revision', async () => {
  model.stages = {}
  model.tasks = [
    {
      file: 'task.bot.md',
      hash: 'version',
      readOnly: false,
      document: { ...doc, status: 'waiting_review' },
    },
  ]
  await act(async () => root.render(<Harness />))
  expect(el.textContent).not.toContain('确认合入主工作区')
  await click('审阅 Diff')
  expect(el.textContent).toContain('+full diff')
  expect(el.textContent).toContain('门禁退出码 · 0')
  await click('确认合入主工作区')
  expect(api.merge).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 'exact', expectedHash: 'version' }),
  )
})
it('keeps manual and legacy sessions separate from managed chat', () => {
  const user = createAgentConversationState('user', { workspaceRef: workspace })
  delete user.managedBy
  const worker = createAgentConversationState('worker', {
    workspaceRef: workspace,
    supervisorRef: { scope: 'project', taskId: 'task', stepId: 'S1' },
  })
  expect(
    projectConversationGroups(['worker', 'user'], { worker, user }, workspace).current,
  ).toEqual([user])
})
