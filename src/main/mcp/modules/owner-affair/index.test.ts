import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { OwnerAffairTools } from '.'
import type { ToolExecutionContext } from '../../types'
import type { AffairDirectoryService } from '../../../owner/affair-directory'

it('rejects direct invocation outside a signed desk run and rejects injected owner or writable fields', async () => {
  const ownerId = randomUUID()
  const desk: ToolExecutionContext = {
    agentRunId: 'run',
    conversationId: 'owner-desk-' + ownerId,
    ownerSession: { ownerId, affairId: null },
    ownerDeskFiles: { workspace: '/project', readRoots: [], deniedRoots: [] },
    trustedWorkspace: { kind: 'local', rootPath: '/project', workspaceKey: '/project' },
  }
  const list = vi.fn()
  const tools = new OwnerAffairTools(
    { deskSummaries: list } as unknown as AffairDirectoryService,
    vi.fn(),
    vi.fn(),
    vi.fn(),
  )
  expect(tools.isVisible(desk)).toBe(true)
  for (const context of [
    {},
    { ...desk, conversationId: 'normal' },
    { ...desk, conversationId: 'owner-desk-' + randomUUID() },
    { ...desk, agentRunId: null },
    { ...desk, ownerExecutionId: ownerId },
    { ...desk, ownerDeskFiles: undefined },
    ...['main', 'a'].map((mode) => ({
      ...desk,
      conversationId: 'owner-' + ownerId + '-' + mode,
      ownerSession: { ownerId, affairId: ownerId },
    })),
  ]) {
    expect(tools.isVisible(context)).toBe(false)
    await expect(tools.execute('owner_affair_list', {}, context)).rejects.toThrow('仅负责 Bot')
  }
  await expect(tools.execute('owner_affair_list', { ownerId }, desk)).rejects.toThrow()
  await expect(
    tools.execute(
      'owner_affair_propose_revision',
      { affairId: randomUUID(), revision: 1, changes: { confirmed: true } },
      desk,
    ),
  ).rejects.toThrow()
  expect(list).not.toHaveBeenCalled()
})

it('excludes a denied physical affair from every desk tool before opening its journal', async () => {
  const ownerId = randomUUID()
  const affairId = randomUUID()
  const allowed = '/project/allowed'
  const hidden = '/project/Café'
  const context: ToolExecutionContext = {
    conversationId: 'owner-desk-' + ownerId,
    agentRunId: 'r',
    ownerSession: { ownerId, affairId: null },
    ownerDeskFiles: {
      workspace: '/project',
      readRoots: [allowed, hidden],
      deniedRoots: [
        process.platform === 'darwin' || process.platform === 'win32'
          ? hidden.toUpperCase().normalize('NFD')
          : hidden,
      ],
    },
    trustedWorkspace: { kind: 'local', rootPath: '/project', workspaceKey: '/project' },
  }
  const affairs = {
    deskSummaries: vi.fn(async () => ({ items: [] })),
    proposeDeskRevision: vi.fn(async () => ({})),
  }
  const tools = new OwnerAffairTools(
    affairs as unknown as AffairDirectoryService,
    vi.fn(),
    vi.fn(),
    vi.fn(),
  )
  await tools.execute('owner_affair_list', {}, context)
  await tools.execute('owner_affair_read', { affairId }, context)
  await tools.execute(
    'owner_affair_propose_revision',
    { affairId, revision: 1, changes: { note: '待确认' } },
    context,
  )
  expect(affairs.deskSummaries.mock.calls).toEqual([
    [ownerId, [allowed], undefined, undefined],
    [ownerId, [allowed], affairId],
  ])
  expect(affairs.proposeDeskRevision).toHaveBeenCalledWith(
    ownerId,
    affairId,
    1,
    { note: '待确认' },
    [allowed],
  )
})
