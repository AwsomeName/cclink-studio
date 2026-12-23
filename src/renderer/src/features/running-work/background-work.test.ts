import { describe, it, expect, vi, afterEach } from 'vitest'
import type { Affair } from '@shared/owner/affair'
import type {
  ScheduledTaskSnapshot,
  ScheduledTaskRunStatus,
} from '@shared/scheduled-task/scheduled-task-types'
import {
  createAgentConversationState,
  type AgentRunStatus,
} from '../agent-conversations/conversation-state'
import { classifyWork, rememberFailure, type ProjectWork } from './background-work'
import { readProjectWork } from './use-project-work'

const empty = { conversations: [], projects: [], bots: [], owners: [] }
const conversation = (runStatus: AgentRunStatus, id = 'agent') => ({
  ...createAgentConversationState(id),
  runStatus,
  lastRunId: 'first',
  updatedAt: 1,
})
const task = (status?: ScheduledTaskRunStatus, id = 'first') =>
  ({
    definition: { id: 'task', title: '日报' },
    activation: { enabled: true },
    latestRun: status ? { status, id, createdAt: 2 } : undefined,
  }) as ScheduledTaskSnapshot
const web = (status: ProjectWork['affairs'][number]['status'], updatedAt = '2026-01-01') => ({
  id: 'web',
  title: '发布',
  kind: 'article-publishing' as const,
  status,
  updatedAt,
})
const project: ProjectWork = { path: '/test', tasks: [], affairs: [] }
afterEach(() => vi.unstubAllGlobals())
describe('后台工作', () => {
  it('only includes other notified affairs and missing Bots, latest first', () => {
    const affair = { id: 'a', updated: 1 } as Affair
    const item = {
      affair,
      title: '确认',
      bot: '小研',
      path: '/a',
      current: false,
      notifyOutsideDesk: true,
    }
    const bot = { id: 'b', name: '小芯', missing: true, updatedAt: 2, path: '/b' }
    expect(
      classifyWork({
        ...empty,
        owners: [item, { ...item, current: true }, { ...item, notifyOutsideDesk: false }],
        bots: [bot, { ...bot, missing: false }],
      }).map((r) => [r.group, r.title]),
    ).toEqual([
      ['pending', '小芯 需修复归属'],
      ['pending', '确认'],
    ])
  })
  it('只把同项目同轮网页接管请求合并到原会话', () => {
    const c = conversation('running')
    const conversations = [
      { ...c, runtime: { ...c.runtime, workspaceRef: { kind: 'local' as const, path: '/a' } } },
    ]
    expect(
      classifyWork({
        ...empty,
        conversations,
        accountWaits: new Set([JSON.stringify(['/a', c.id, 'first'])]),
      }),
    ).toMatchObject([{ group: 'pending', title: expect.stringContaining('请选择网站账号') }])
    const page = {
      downloadIds: [],
      id: 'page',
      tabId: 'tab',
      startedAt: 1,
      goal: '网页',
      status: 'paused' as const,
      takeoverReason: '需验证',
      correlation: {
        workspaceKey: '/a',
        conversationId: c.id,
        agentRunId: 'first',
        agentSessionRef: null,
        profileId: null,
      },
    }
    expect(classifyWork({ ...empty, conversations, browserTasks: [page] })).toMatchObject([
      { group: 'pending' },
    ])
    for (const other of [{ workspaceKey: '/b' }, { agentRunId: 'old' }])
      expect(
        classifyWork({
          ...empty,
          conversations,
          browserTasks: [{ ...page, correlation: { ...page.correlation, ...other } }],
        }),
      ).toMatchObject([{ group: 'running' }])
  })
  it('excludes archived and Bot conversations, includes loading', () => {
    const states: AgentRunStatus[] = [
      'idle',
      'completed',
      'cancelled',
      'starting',
      'running',
      'cancelling',
      'failed',
      'interrupted',
    ]
    const conversations = [
      ...states.map((s) => conversation(s, s)),
      conversation('failed', 'owner-1'),
      { ...conversation('running'), archivedAt: 2 },
      { ...conversation('idle', 'loading'), loading: true },
    ]
    expect(classifyWork({ ...empty, conversations }).map((r) => [r.key, r.group])).toEqual([
      ['conversation:failed', 'failed'],
      ['conversation:interrupted', 'failed'],
      ['conversation:starting', 'running'],
      ['conversation:running', 'running'],
      ['conversation:cancelling', 'running'],
      ['conversation:loading', 'running'],
    ])
  })
  it('only includes relevant latest runs and never terminals', () => {
    const statuses: ScheduledTaskRunStatus[] = [
      'queued',
      'running',
      'completed',
      'failed',
      'cancelled',
      'interrupted',
      'missed',
      'skipped',
    ]
    const source = {
      ...project,
      tasks: [task(), ...statuses.map((s) => task(s, s))],
      terminals: [{ status: 'running' }],
    }
    expect(
      classifyWork({ ...empty, projects: [source] }).map((r) => [
        r.group,
        'task' in r.target && r.target.task.latestRun?.status,
      ]),
    ).toEqual([
      ['failed', 'failed'],
      ['failed', 'interrupted'],
      ['running', 'queued'],
      ['running', 'running'],
    ])
  })
  it('groups web affairs and publishing by actual status', () => {
    const statuses: ProjectWork['affairs'][number]['status'][] = [
      'draft',
      'active',
      'needs-attention',
      'waiting-external',
      'paused',
      'completed',
      'failed',
      'cancelled',
    ]
    const affairs = statuses.map((s) => web(s))
    expect(
      classifyWork({ ...empty, projects: [{ ...project, affairs }] }).map((r) => [
        r.group,
        'web' in r.target && r.target.web.status,
      ]),
    ).toEqual([
      ['pending', 'needs-attention'],
      ['failed', 'failed'],
      ['waiting', 'waiting-external'],
      ['paused', 'paused'],
      ['unknown', 'active'],
    ])
  })
  it('hides processed history, keeps a new failure and separates active work from unstarted drafts', () => {
    const previous = task('failed', 'old')
    previous.latestRun!.handledAt = 123
    const projects = [
      {
        ...project,
        tasks: [previous, task('failed', 'new')],
        affairs: [
          { ...web('active'), archivedAt: '2026-12-12' },
          { ...web('active'), live: true },
          { ...web('active'), live: false, started: false },
        ],
      },
    ]
    expect(classifyWork({ ...empty, projects }).map((r) => r.group)).toEqual([
      'failed',
      'running',
      'idle',
    ])
  })

  it('keeps the same failure visible in another project with identical conversation and run ids', () => {
    const c = conversation('failed')
    const at = (path: string) => ({
      ...c,
      runtime: { ...c.runtime, workspaceRef: { kind: 'local' as const, path } },
    })
    const ignored = classifyWork({ ...empty, conversations: [at('/a')] }).map((row) => row.failure!)
    expect(classifyWork({ ...empty, conversations: [at('/b')] }, ignored)).toHaveLength(1)
  })

  it('ignores only one occurrence per source, with a 200 entry limit', () => {
    const input = {
      ...empty,
      conversations: [conversation('interrupted')],
      projects: [{ ...project, tasks: [task('failed')], affairs: [web('failed')] }],
    }
    const rows = classifyWork(input)
    expect(rows.map((r) => r.time)).toEqual([Date.parse('2026-01-01'), 2, 1])
    const ignored = rows.map((r) => r.failure!)
    expect(classifyWork(input, ignored)).toEqual([])
    expect(
      classifyWork(
        {
          ...empty,
          conversations: [{ ...conversation('failed'), lastRunId: 'second' }],
          projects: [
            {
              ...project,
              tasks: [task('failed', 'second')],
              affairs: [web('failed', '2026-01-02')],
            },
          ],
        },
        ignored,
      ),
    ).toHaveLength(3)
    expect(
      rememberFailure(
        Array.from({ length: 200 }, (_, i) => String(i)),
        'new',
      ),
    ).toEqual([...Array.from({ length: 199 }, (_, i) => String(i + 1)), 'new'])
  })
  it('skips vanished folders, isolates errors and keeps valid results', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce({
        success: false,
        error: { code: 'SCHEDULED_TASK_WORKSPACE_MISSING' },
      })
      .mockResolvedValueOnce({
        success: false,
        error: { code: 'SCHEDULED_TASK_WORKSPACE_UNAVAILABLE' },
      })
      .mockRejectedValueOnce(Error('private details'))
      .mockResolvedValue({ success: true, tasks: [task('running')] })
    const getSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValue({ success: true, affairs: [web('active')] })
    vi.stubGlobal('window', {
      cclinkStudio: {
        scheduledTasks: { inspect },
        workspaceState: { backgroundWork: getSnapshot },
      },
    })
    const result = await Promise.all(
      ['gone', 'unknown', 'error', 'partial', 'ok'].map(readProjectWork),
    )
    expect(result).toMatchObject([
      null,
      { reason: '需要先打开项目确认身份' },
      { reason: '暂时读不到，打开项目后再看' },
      { tasks: [task('running')], reason: '项目记录暂时不可用' },
      { affairs: [web('active')] },
    ])
    expect(getSnapshot).toHaveBeenCalledTimes(2)
  })
})
