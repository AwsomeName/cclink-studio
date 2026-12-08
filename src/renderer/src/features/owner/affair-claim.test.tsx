import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { Affair, HomeLocation } from '@shared/owner/affair'
import { AffairClaim } from './affair-claim'
import { assignAffair } from './owner-affair-actions'
import { createBotNow } from './bot-create'
import { useOwnerProfiles } from './owner-profiles-store'
import { useOwners } from './owner-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

const affair: Affair = {
  id: 'queued',
  title: '核对记录',
  goal: '核对记录',
  sources: [],
  confirmed: false,
  updated: 0,
  attempt: null,
  run: null,
  issue: '',
  result: null,
  method: null,
  workspaceHome: { kind: 'local', path: '/biology', label: '生信项目' },
  directory: { path: '/affair', files: [], revision: 1 },
}
const render = (workspace: WorkspaceRef, at?: HomeLocation) =>
  renderToStaticMarkup(
    createElement(AffairClaim, {
      a: affair,
      workspace,
      at,
      spaces: null,
      owners: [],
      notify: vi.fn(),
    }),
  )

afterEach(() => {
  vi.unstubAllGlobals()
  useOwnerProfiles.setState(useOwnerProfiles.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useOwners.setState(useOwners.getInitialState(), true)
})

it('offers only a project switch for a foreign affair and offers creation in its own project', () => {
  const elsewhere = render({ kind: 'local', path: '/robot' })
  expect(elsewhere).toContain('切到「生信项目」再认领')
  expect(elsewhere).not.toContain('<select')
  expect(elsewhere).not.toContain('＋ 新建 Bot')
  expect(render({ kind: 'local', path: '/biology' })).toContain('＋ 新建 Bot')
  const missing = render({ kind: 'local', path: '/biology' }, { status: 'missing' })
  expect(missing).not.toContain('＋ 新建 Bot')
  expect(missing).not.toContain('<button')
})

it('requests the claim home even if the active project has changed before Bot creation', async () => {
  useOwnerProfiles.setState({ loaded: true })
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/robot' } })
  const create = vi.fn().mockRejectedValue(Error('只能在当前项目创建 Bot'))
  vi.stubGlobal('window', { cclinkStudio: { ownerProfiles: { create } } })
  await expect(createBotNow(affair.workspaceHome)).rejects.toThrow('只能在当前项目创建 Bot')
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceHome: affair.workspaceHome }),
  )
})

it('branches on the assignment failure code and mirrors only successful records', async () => {
  const assign = vi
    .fn()
    .mockResolvedValueOnce({ code: 'CROSS_WORKSPACE_REASSIGN_FORBIDDEN', error: 'server detail' })
    .mockResolvedValueOnce(affair)
  vi.stubGlobal('window', { cclinkStudio: { ownerDirectories: { assign } } })
  await expect(assignAffair(affair.id, 'bot', 1)).rejects.toMatchObject({
    code: 'CROSS_WORKSPACE_REASSIGN_FORBIDDEN',
    message: '请选择交办所在项目的 Bot',
  })
  expect(useOwners.getState().items).not.toContainEqual(affair)
  expect(await assignAffair(affair.id, 'bot', 1)).toEqual(affair)
  expect(useOwners.getState().items).toContainEqual(affair)
})
