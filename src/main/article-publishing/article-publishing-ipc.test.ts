import { it, expect, vi } from 'vitest'
import { registerArticlePublishingIpc } from './article-publishing-ipc'
import { articlePublishingIpc } from '../../shared/article-publishing/article-publishing'

const ipcMain = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('electron', () => ({ ipcMain }))

it('binds all publishing commands to one activation and rejects stale receipts even after returning to the same project', async () => {
  const ref = { kind: 'local' as const, path: '/a' }
  let generation = 5
  const guard = {
    assert: vi.fn(),
    isTrusted: () => true,
    workspaceActivation: () => ({ ref, workspacePath: ref.path, generation }),
  }
  const inspectManuscript = vi.fn(async () => ({ success: true, data: {} }))
  const workspace = { getLocalProjectId: vi.fn(async () => 'project') }
  registerArticlePublishingIpc(
    () => ({ inspectManuscript }) as never,
    () => workspace as never,
    guard,
  )
  for (const contract of Object.values(articlePublishingIpc))
    expect(contract.foreground).toBe('workspace')
  const invoke = ipcMain.handle.mock.calls.find(
    ([name]) => name === articlePublishingIpc.inspectManuscript.channel,
  )![1]
  const input = { workspaceRef: ref, platform: 'zhihu', path: '/a/paper.md' }
  expect(() => invoke({}, 4, input)).toThrow('工作空间已变化')
  expect(
    await invoke({}, 5, { ...input, workspaceRef: { kind: 'local', path: '/b' } }),
  ).toMatchObject({ success: false })
  expect(workspace.getLocalProjectId).not.toHaveBeenCalled()
  const late = invoke({}, 5, input)
  generation += 2
  expect(await late).toMatchObject({ success: false })
  expect(inspectManuscript).not.toHaveBeenCalled()
  expect(await invoke({}, 7, input)).toMatchObject({ success: true })
  expect(inspectManuscript).toHaveBeenCalledOnce()
})
