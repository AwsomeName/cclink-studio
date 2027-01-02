import { localWorkspaceRef } from '../../shared/workspace-ref'
import { CapabilityAgentBinding } from './capability-agent-binding'
import { shell } from 'electron'
import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { cp, readFile, rename, writeFile } from 'node:fs/promises'
import { FileService } from '../fs/file-service'
import { CustomCapabilityService } from './custom-capability-service'
import { fixture } from './test-fixture'
vi.mock('electron', () => ({ app: { getPath: () => '' }, shell: { trashItem: vi.fn() } }))
async function setup() {
  const dirs = await fixture()
  const { root, user } = dirs
  let git = 0
  const service = new CustomCapabilityService(
    user,
    new FileService({ getActiveWorkspace: () => root }),
    () => git,
  )
  const item = await service.create(localWorkspaceRef(root), { name: 'Demo' })
  return {
    ...dirs,
    item,
    service,
    html: join(root, item.definitionPath, 'main.html'),
    git: () => git++,
  }
}
it('does not transfer trust after project replacement or registry corruption', async () => {
  const { root, user, service, item } = await setup()
  await rename(root, root + '-old')
  await cp(root + '-old', root, { recursive: true })
  expect((await service.open(localWorkspaceRef(root), item.id)).status).toBe('untrusted')
  await expect(service.loadTrusted(localWorkspaceRef(root), item.id)).rejects.toMatchObject({
    code: 'denied',
  })
  await service.trust(localWorkspaceRef(root), item.id, { expectedHash: item.hash })
  await writeFile(join(user, 'custom-capabilities/registry.json'), '{')
  await expect(service.loadTrusted(localWorkspaceRef(root), item.id)).rejects.toMatchObject({
    code: 'denied',
  })
})
it('pins bytes, detects stale trust, and isolates invalid manifests in the scan', async () => {
  const { root, service, item, html } = await setup()
  const old = await service.loadTrusted(localWorkspaceRef(root), item.id)
  await writeFile(html, 'changed')
  expect(old.files.get('main.html')!.toString()).not.toBe('changed')
  await expect(
    service.trust(localWorkspaceRef(root), item.id, { expectedHash: item.hash }),
  ).rejects.toMatchObject({
    code: 'conflict',
  })
  const detail = await service.open(localWorkspaceRef(root), item.id)
  expect(detail.changes).toEqual([{ path: 'main.html', kind: 'changed' }])
  const other = await service.create(localWorkspaceRef(root), { name: 'Demo' })
  expect(other.id).not.toBe(item.id)
  await writeFile(join(root, other.definitionPath, 'capability.json'), '{"schemaVersion":2}')
  expect((await service.list(localWorkspaceRef(root))).items.map((x) => x.status)).toEqual([
    'changed',
    'unsupported-version',
  ])
})
it('serializes edits, restores the latest ready hash and makes restore undoable', async () => {
  const { root, service, item, html } = await setup()
  await service.health(await service.loadTrusted(localWorkspaceRef(root), item.id), 'ready')
  const first = await service.setSidebar(localWorkspaceRef(root), item.id, {
    enabled: true,
    expectedHash: item.hash,
  })
  expect(first).toMatchObject({ hasSidebar: false, sidebarFallback: '缺少 sidebar.html' })
  const renamed = await service.rename(localWorkspaceRef(root), item.id, {
    name: 'Next',
    expectedHash: first.hash,
  })
  await expect(
    service.rename(localWorkspaceRef(root), item.id, {
      name: 'Conflict',
      expectedHash: first.hash,
    }),
  ).rejects.toMatchObject({ code: 'conflict' })
  const restored = await service.restore(localWorkspaceRef(root), item.id, {
    expectedHash: renamed.hash,
  })
  expect(restored.hash).toBe(item.hash)
  const [snapshot] = await service.snapshots(localWorkspaceRef(root), item.id)
  const undo = await service.restore(localWorkspaceRef(root), item.id, {
    snapshotId: snapshot.snapshotId,
    expectedHash: restored.hash,
  })
  expect(undo.hash).toBe(renamed.hash)
  await writeFile(html, '')
  const invalid = await service.open(localWorkspaceRef(root), item.id)
  expect(invalid.status).toBe('invalid')
  expect(
    (await service.restore(localWorkspaceRef(root), item.id, { expectedHash: invalid.hash })).hash,
  ).toBe(item.hash)
})
it.each(['failed', 'git', 'success'])(
  'holds a design lease and checks trust after %s',
  async (reason) => {
    const { root, service, item, html, git } = await setup()
    const lease = await service.beginDesignRun({ root, id: item.id, runId: '1' })
    await expect(
      service.remove(localWorkspaceRef(root), item.id, { expectedHash: item.hash }),
    ).rejects.toThrow(/停止/)
    await writeFile(html, 'updated')
    await lease.data.write('data/demo/item.json', '{}', null)
    await expect(service.loadTrusted(localWorkspaceRef(root), item.id)).rejects.toThrow()
    if (reason === 'git') git()
    const report = await service.finishDesignRun(lease, { failed: reason === 'failed' })
    expect(report).toMatchObject({
      trusted: reason === 'success',
      changedData: ['data/demo/item.json'],
    })
    expect((await service.open(localWorkspaceRef(root), item.id)).status).toBe(
      reason === 'success' ? 'ready' : 'changed',
    )
    expect(await readFile(html, 'utf8')).toBe('updated')
  },
)

it('snapshots the definition and trashes only its directory, leaving data intact', async () => {
  const { root, service, item } = await setup()
  const def = await service.loadTrusted(localWorkspaceRef(root), item.id)
  await service.data(def, def.project.assertCurrent).write('data/demo/keep.json', '{}', null)
  await service.remove(localWorkspaceRef(root), item.id, { expectedHash: item.hash })
  expect(shell.trashItem).toHaveBeenCalledWith(join(root, item.definitionPath))
  expect((await service.snapshots(localWorkspaceRef(root), item.id))[0]).toMatchObject({
    hash: item.hash,
    reason: 'remove',
  })
  expect(await readFile(join(root, 'data/demo/keep.json'), 'utf8')).toBe('{}')
  await expect(service.loadTrusted(localWorkspaceRef(root), item.id)).rejects.toMatchObject({
    code: 'denied',
  })
})

it('keeps work and design sessions unique across replacements, rejects missing and ineligible targets', async () => {
  const { root, service, item } = await setup()
  const eligible = vi.fn(async () => true)
  const binding = new CapabilityAgentBinding(service, {
    eligible,
    error: vi.fn(),
    finished: vi.fn(),
    refresh: vi.fn(),
  })
  const work = {
    workspacePath: root,
    id: item.id,
    mode: 'work' as const,
    conversationId: 'agent-1-work',
    replace: false,
  }
  const design = { ...work, mode: 'design' as const }
  await binding.bindSession(work)
  await expect(binding.bindSession(design)).rejects.toThrow()
  await expect(binding.bindSession({ ...work, conversationId: 'agent-1-new' })).rejects.toThrow()
  await binding.bindSession({ ...work, conversationId: 'agent-1-new', replace: true })
  expect(await binding.session(work)).toEqual({ conversationId: 'agent-1-new' })
  expect(await binding.session(design)).toEqual({ conversationId: null })
  eligible.mockResolvedValue(false)
  expect(await binding.session(work)).toEqual({ conversationId: null })
  await expect(binding.bindSession(design)).rejects.toThrow()
  eligible.mockResolvedValue(true)
  await binding.bindSession(design)
  await rename(root, root + '-old')
  await cp(root + '-old', root, { recursive: true })
  await expect(binding.prepareRun({ ...design, runId: 'r' })).rejects.toThrow()
})
it.each([true, false])(
  'snapshots selection and only trusts successful design changes (failed=%s)',
  async (failed) => {
    const { root, service, item, html } = await setup()
    const finished = vi.fn()
    const binding = new CapabilityAgentBinding(service, {
      eligible: async () => true,
      error: () => ({ message: 'boom' }),
      finished,
      refresh: vi.fn(),
    })
    const design = {
      workspacePath: root,
      id: item.id,
      mode: 'design' as const,
      conversationId: 'agent-2-design',
      replace: false,
    }
    const work = { ...design, mode: 'work' as const, conversationId: 'agent-2-work' }
    await binding.bindSession(design)
    await binding.bindSession(work)
    await service.select(await service.loadTrusted(localWorkspaceRef(root), item.id), {
      id: 'sel',
      title: 'selected-data',
    })
    await writeFile(join(root, 'AGENTS.md'), 'PROJECT_RULE')
    const turn = await binding.prepareRun({ ...work, runId: 'w' })
    expect(turn?.contextText).toContain('PROJECT_RULE')
    expect(turn?.contextText).toContain('selected-data')
    expect(turn?.contextText).toContain('处理步骤')
    expect(turn).not.toHaveProperty('executionRoot')
    await binding.finishRun({ runId: 'w', failed: false })
    const run = await binding.prepareRun({ ...design, runId: 'd' })
    expect(run).toMatchObject({
      executionRoot: join(root, item.definitionPath),
      kind: 'capability',
    })
    expect(run?.contextText).toContain('PROJECT_RULE')
    expect(run?.contextText).toContain('boom')
    expect(run?.contextText).toContain('默认只改能力目录')
    await writeFile(html, '<p>changed</p>')
    await binding.finishRun({ runId: 'd', failed })
    await binding.finishRun({ runId: 'd', failed: false })
    expect(finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ trusted: !failed }))
    expect((await service.open(localWorkspaceRef(root), item.id)).status).toBe(
      failed ? 'changed' : 'ready',
    )
    await writeFile(html, '<p>external</p>')
    expect((await binding.prepareRun({ ...work, runId: 'w2' }))?.contextText).not.toContain(
      '处理步骤',
    )
    await binding.finishRun({ runId: 'w2', failed: false })
    expect((await service.open(localWorkspaceRef(root), item.id)).status).toBe('changed')
    await binding.prepareRun({ ...design, runId: 'd2' })
    await binding.finishRun({ runId: 'd2', failed: false })
    expect((await service.open(localWorkspaceRef(root), item.id)).status).toBe('changed')
  },
)

it('requires exact trusted bytes to choose a home and follows renames by id', async () => {
  const { root, service, item, html } = await setup()
  const ref = localWorkspaceRef(root)
  const selection = { id: item.id, expectedHash: item.hash }
  await writeFile(html, 'new')
  await expect(service.home(ref, selection)).rejects.toMatchObject({ code: 'conflict' })
  const changed = await service.open(ref, item.id)
  selection.expectedHash = changed.hash
  await expect(service.home(ref, selection)).rejects.toMatchObject({ code: 'denied' })
  expect(await service.home(ref)).toBeNull()
  await service.trust(ref, item.id, selection)
  expect(await service.home(ref, selection)).toBe(item.id)
  const renamed = await service.rename(ref, item.id, { ...selection, name: 'Another' })
  expect(await service.home(ref)).toBe(item.id)
  await rename(html, html + '.moved')
  expect(await service.home(ref)).toBe(item.id)
  await rename(html + '.moved', html)
  vi.mocked(shell.trashItem).mockResolvedValueOnce(undefined)
  await service.remove(ref, item.id, { expectedHash: renamed.hash })
  expect(await service.home(ref)).toBeNull()
  await service.dispose()
})
