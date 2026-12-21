// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import {
  requestWorkCleanup,
  applyCleanup,
  previewCleanup,
  localConversations,
  listCleanupRoots,
} from './work-cleanup'
import { WorkCleanupDialog } from './WorkCleanupDialog'
import type { BackgroundWorkRequest } from '@shared/background-work'
const conversations: Record<string, unknown> = {}
vi.mock('../../stores/agent-store', () => ({
  useAgentStore: { getState: () => ({ conversations }) },
}))
vi.mock('../../stores/open-projects-store', () => ({
  captureProjectOpening: () => () => true,
  recentClosedWorkspaces: () => ({ '/recent': Date.now() }),
  useOpenProjectsStore: { getState: () => ({ openProjectPaths: ['/open'] }) },
}))
vi.mock('../workspace-open/fixed-spaces-store', () => ({
  useFixedSpacesStore: {
    getState: () => ({
      spaces: { personal: { workspacePath: '/home' }, company: { workspacePath: '/company' } },
    }),
  },
}))
vi.mock('../../utils/workspace-state', () => ({
  getWorkspaceStateOwnerKey: () => null,
  getWorkspaceOwnerRevision: () => 0,
}))
it('rechecks old roots, keeping only recent closures, outstanding work and uncertain reads', async () => {
  let enabled = true
  const paths = [
    '/home',
    '/company',
    '/open',
    '/recent',
    '/old',
    '/planned',
    '/failed',
    '/paused',
    '/unreadable',
    '/partial',
    '/chat',
  ]
  conversations.chat = {
    id: 'chat',
    runtime: { workspaceRef: { kind: 'local', path: '/chat' } },
    runStatus: 'failed',
    lastRunId: 'new',
  }
  const inspect = vi.fn(async (path: string) => {
    if (path === '/unreadable') throw Error('unavailable')
    return {
      success: true,
      issues: path === '/partial' ? [{}] : [],
      tasks: [
        {
          activation: { enabled: path === '/planned' && enabled },
          latestRun: { status: 'failed', handledAt: path === '/failed' ? undefined : 123 },
        },
      ],
    }
  })
  vi.stubGlobal('cclinkStudio', {
    scheduledTasks: { inspect },
    workspaceState: {
      listLocalWorkspaces: async () =>
        paths.map((workspacePath) => ({
          workspacePath,
          projectId: workspacePath,
          updatedAt: Date.now(),
        })),
      backgroundWork: async ({ path }: BackgroundWorkRequest) => ({
        success: true,
        affairs: [{ status: 'paused', archivedAt: path === '/paused' ? undefined : 'yesterday' }],
      }),
    },
  })
  try {
    const request = { disableOnly: false, resolve: vi.fn() }
    const listed = async () => (await listCleanupRoots(request)).map((r) => r.path).sort()
    expect(await listed()).toEqual([
      '/chat',
      '/failed',
      '/partial',
      '/paused',
      '/planned',
      '/recent',
      '/unreadable',
    ])
    expect(inspect).toHaveBeenCalledTimes(paths.length - 3)
    enabled = false
    expect(await listed()).not.toContain('/planned')
    enabled = true
    expect(await listed()).toContain('/planned')
    expect(await listCleanupRoots({ ...request, path: '/open' })).toMatchObject([{ path: '/open' }])
  } finally {
    delete conversations.chat
    vi.unstubAllGlobals()
  }
})
it('keeps fixed spaces and open roots out, disables unresolved work and retries only failed selections', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const writes: string[] = []
  vi.stubGlobal('cclinkStudio', {
    scheduledTasks: { inspect: async () => ({ success: true, tasks: [] }) },
    workspaceState: {
      listLocalWorkspaces: async () =>
        ['/open', '/home', '/company', '/old'].map((workspacePath) => ({
          workspacePath,
          projectId: 'one',
        })),
      backgroundWork: async (input: BackgroundWorkRequest) => {
        if (input.action === 'inspect' || input.action === 'summary')
          return {
            success: true,
            affairs: ['one', 'two', 'keep', 'unknown'].map((id) => ({
              id,
              kind: 'generic',
              title: id,
              status: 'paused',
              updatedAt: 'time',
              blocked: id === 'unknown' ? '核验结果' : undefined,
            })),
          }
        if (input.action !== 'archive') throw Error('unexpected command')
        writes.push(input.id)
        return writes.length === 2 ? { success: false, error: '写入失败' } : { success: true }
      },
    },
  })
  const root = createRoot(document.createElement('div'))
  const click = async (name: string) =>
    act(async () => {
      const button = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(name),
      )
      expect(button).toBeTruthy()
      button!.click()
    })
  try {
    await act(async () => {
      root.render(<WorkCleanupDialog />)
      void requestWorkCleanup()
    })
    expect(document.querySelectorAll('.work-cleanup-list button')).toHaveLength(1)
    await click('/old')
    const boxes = document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
    expect(boxes[3].disabled).toBe(true)
    act(() => boxes[2].click())
    await click('确认清理（2）')
    expect(document.body.textContent).toContain('写入失败')
    await click('仅重试失败项')
    expect(writes).toEqual(['one', 'two', 'two'])
    await click('完成')
    expect(document.querySelector('[role=dialog]')).toBeNull()
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('acknowledges only the selected failure and keeps the conversation available for the next run', async () => {
  const c = {
    id: 'thread',
    runtime: { workspaceRef: { kind: 'local', path: '/old' } },
    runStatus: 'failed',
    lastRunId: 'first',
    createdAt: 1,
    updatedAt: 1,
  }
  conversations.thread = c
  vi.stubGlobal('cclinkStudio', {
    scheduledTasks: { inspect: async () => ({ success: true, tasks: [] }) },
    workspaceState: { backgroundWork: async () => ({ success: true, affairs: [] }) },
  })
  try {
    expect(localConversations('/old')).toHaveLength(1)
    const preview = await previewCleanup(
      { path: '/old', workspaceId: 'one' } as Parameters<typeof previewCleanup>[0],
      { disableOnly: false, resolve: vi.fn() },
    )
    c.lastRunId = 'replaced'
    await expect(applyCleanup(preview.rows[0])).rejects.toThrow('会话已变化')
    c.lastRunId = 'first'
    await applyCleanup(preview.rows[0])
    expect(localConversations('/old')).toHaveLength(0)
    c.lastRunId = 'second'
    expect(localConversations('/old')).toHaveLength(1)
  } finally {
    delete conversations.thread
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})
