import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
  rename,
  symlink,
  stat,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import type { AffairRecord, WorkspaceHome } from '../../shared/owner/affair'
import type { OwnerCreateInput, OwnerProfile } from '../../shared/owner/profile'
import { AffairDirectoryService, type AffairProject } from './affair-directory'
import { ownerProfileIpc } from '../../shared/ipc/owner-profile'
import { MAX_DESCRIPTION_BYTES } from '../../shared/owner/profile'
import { OwnerMemoryService } from './owner-memory'
import { OwnerProfileService } from './owner-profiles'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { force: true, recursive: true })))
})
async function setup() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'owner-profiles-')))
  dirs.push(dir)
  // Projects other than My Space whose 交办 folders the service lists (ADR 0053 §4).
  const projects: AffairProject[] = []
  const affairs = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    async () => projects,
  )
  const resetRoleSessions = vi.fn((_id: string, commit: () => Promise<OwnerProfile>) => commit())
  const profiles = new OwnerProfileService(
    join(dir, 'owners'),
    async () => dir,
    { normalize: async (h) => h, locate: async () => ({ status: 'here', path: dir }) },
    (ids) => affairs.migrateOwnerHomes(ids),
    () => ({ workspacePath: dir, generation: 0 }),
    (ref) => ref.roleId === 'research' && ref.version === 2,
    resetRoleSessions,
  )
  return { dir, profiles, resetRoleSessions, projects }
}
const input: OwnerCreateInput = {
  workspaceHome: { kind: 'personal' },
  name: '研究员',
  avatar: { glyph: '研', color: 'blue' },
  roleRef: null,
  duty: '查开源芯片资料',
  level: 'full',
}

it('creates Owners with their own readable folder and never overwrites the user’s description', async () => {
  const { dir, profiles } = await setup()
  const a = await profiles.create(input)
  const b = await profiles.create(input)
  expect(await profiles.locateHomes()).toEqual({
    [a.id]: { status: 'here', path: dir },
    [b.id]: { status: 'here', path: dir },
  })
  expect([a.folder, b.folder]).toEqual(['研究员', '研究员 (2)'])
  const file = join(dir, 'Owner', '研究员', '描述.md')
  expect(await readFile(file, 'utf8')).toContain('查开源芯片资料')
  await writeFile(file, '# 我自己写的')
  await profiles.update(a.id, { ...input, duty: '换一个职责', level: 'ask' })
  expect(await profiles.description(a.id)).toBe('# 我自己写的')
  expect((await profiles.list()).items.map((p) => [p.name, p.level])).toEqual([
    ['研究员', 'ask'],
    ['研究员', 'full'],
  ])
})

it('serializes saves and requires a fresh disk hash even for a conflict overwrite', async () => {
  const { dir, profiles } = await setup()
  const p = await profiles.create(input)
  const path = join(dir, 'Owner', p.folder, '描述.md')
  const original = await profiles.descriptionSnapshot(p.id)
  const inode = (await stat(path)).ino
  const [first, second] = await Promise.all([
    profiles.saveDescription(p.id, 'first', original.hash),
    profiles.saveDescription(p.id, 'second', original.hash),
  ])
  expect(first.status).toBe('saved')
  expect((await stat(path)).ino).not.toBe(inode)
  expect(second).toMatchObject({ status: 'conflict', current: { content: 'first' } })
  const seen = await profiles.descriptionSnapshot(p.id)
  await writeFile(path, 'external')
  const conflict = await profiles.saveDescription(p.id, 'second', seen.hash)
  expect(conflict).toMatchObject({ status: 'conflict', current: { content: 'external' } })
  if (conflict.status !== 'conflict') throw Error('Expected external change')
  await writeFile(path, 'external again')
  const retry = await profiles.saveDescription(p.id, 'second', conflict.current.hash)
  expect(retry).toMatchObject({ status: 'conflict', current: { content: 'external again' } })
  expect(await readFile(path, 'utf8')).toBe('external again')
  if (retry.status !== 'conflict') throw Error('Expected second external change')
  expect((await profiles.saveDescription(p.id, '', retry.current.hash)).status).toBe('saved')
  expect(await readFile(path, 'utf8')).toBe('')
})

it('enforces the UTF-8 byte ceiling in the service and IPC, including the exact boundary', async () => {
  const { profiles } = await setup()
  const p = await profiles.create(input)
  const original = await profiles.descriptionSnapshot(p.id)
  const limit = '研'.repeat(Math.floor(MAX_DESCRIPTION_BYTES / 3)) + 'a'
  const args = [p.id, limit, original.hash]
  expect(ownerProfileIpc.saveDescription.parseArgs(args)).toEqual(args)
  expect(() =>
    ownerProfileIpc.saveDescription.parseArgs([p.id, limit + 'a', original.hash]),
  ).toThrow()
  expect(() => ownerProfileIpc.saveDescription.parseArgs([p.id, '', null])).toThrow()
  expect(() =>
    ownerProfileIpc.saveDescription.parseArgs(['../elsewhere', '', original.hash]),
  ).toThrow()
  await expect(profiles.saveDescription(p.id, limit + 'a', original.hash)).rejects.toThrow('64 KB')
  expect((await profiles.saveDescription(p.id, limit, original.hash)).status).toBe('saved')
  expect(await profiles.description(p.id)).toBe(limit)
})

it('rejects symlinked descriptions and owner folders before replacing a file', async () => {
  const { dir, profiles } = await setup()
  const p = await profiles.create(input)
  const folder = join(dir, 'Owner', p.folder)
  const file = join(folder, '描述.md')
  const snapshot = await profiles.descriptionSnapshot(p.id)
  const moved = join(dir, 'external')
  await rename(folder, moved)
  await symlink(moved, folder)
  await expect(profiles.saveDescription(p.id, 'local', snapshot.hash)).rejects.toThrow()
  await rm(folder)
  await rename(moved, folder)
  await rename(file, moved)
  await symlink(moved, file)
  await expect(profiles.saveDescription(p.id, 'local', snapshot.hash)).rejects.toThrow()
  expect(await readFile(moved, 'utf8')).toBe(snapshot.content)
})

it('updates only the role reference and rejects an unavailable version', async () => {
  const { profiles } = await setup()
  const p = await profiles.create(input)
  const description = await profiles.description(p.id)
  const roleRef = { roleId: 'research', version: 2 }
  const updated = await profiles.update(p.id, { ...input, roleRef })
  expect(updated).toEqual({ ...p, updatedAt: updated.updatedAt, roleRef })
  await expect(
    profiles.update(p.id, { ...input, roleRef: { ...roleRef, version: 3 } }),
  ).rejects.toThrow('角色版本不可用')
  expect(await profiles.get(p.id)).toEqual(updated)
  expect(await profiles.description(p.id)).toBe(description)
})

it('validates the role before creating a Bot folder or profile', async () => {
  const { dir, profiles } = await setup()
  await expect(
    profiles.create({ ...input, roleRef: { roleId: 'missing', version: 1 } }),
  ).rejects.toThrow('角色版本不可用')
  await expect(stat(join(dir, 'Owner'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await profiles.list()).items).toEqual([])
})

it('only changes the role after its native sessions have been cleared', async () => {
  const { profiles, resetRoleSessions } = await setup()
  const p = await profiles.create({ ...input, roleRef: { roleId: 'research', version: 2 } })
  await profiles.update(p.id, { ...p, duty: 'edited' })
  expect(resetRoleSessions).not.toHaveBeenCalled()
  resetRoleSessions.mockRejectedValueOnce(Error('session reset failed'))
  await expect(profiles.update(p.id, { ...p, roleRef: null })).rejects.toThrow(
    'session reset failed',
  )
  expect((await profiles.get(p.id))?.roleRef).toEqual(p.roleRef)
  resetRoleSessions.mockImplementationOnce(async (id, commit) => {
    // A preparing run can finish its profile read while its native session is drained.
    expect((await profiles.get(id))?.roleRef).toEqual(p.roleRef)
    return commit()
  })
  await profiles.update(p.id, { ...p, roleRef: null })
  expect(resetRoleSessions).toHaveBeenLastCalledWith(p.id, expect.any(Function))
  expect((await profiles.get(p.id))?.roleRef).toBeNull()
})

it('keeps an unreadable profiles file instead of replacing it', async () => {
  const { dir, profiles } = await setup()
  await profiles.create(input)
  await writeFile(join(dir, 'owners', 'profiles.json'), '{broken')
  expect((await profiles.list()).error).toContain('已保留原文件')
  await expect(profiles.create(input)).rejects.toThrow('已保留原文件')
  expect(await readFile(join(dir, 'owners', 'profiles.json'), 'utf8')).toBe('{broken')
})

it('rejects names that would escape the Owner folder', async () => {
  const { profiles } = await setup()
  await expect(profiles.create({ ...input, name: '../x' })).rejects.toThrow()
  await expect(profiles.create({ ...input, name: '..' })).rejects.toThrow()
})

it('binds an affair to an active Owner only through assign, never through a plain save', async () => {
  const { dir, profiles } = await setup()
  const owner = await profiles.create(input)
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async (id) => {
      const p = await profiles.get(id)
      return p?.status === 'active' ? p.workspaceHome : undefined
    },
  )
  const affair: AffairRecord = {
    id: randomUUID(),
    title: 'Ibex',
    goal: '寄存器入门卡',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  const legacy = await store.save(affair, 0)
  expect(legacy.ownerId ?? null).toBeNull()
  await expect(
    store.save({ ...legacy, ownerId: owner.id }, legacy.directory!.revision),
  ).rejects.toThrow('只能通过认领或改派')
  await expect(store.assign(affair.id, randomUUID(), legacy.directory!.revision)).rejects.toThrow(
    '不存在或已停用',
  )
  const other = await profiles.create({
    ...input,
    name: '同事',
    workspaceHome: { kind: 'local', path: dir, projectId: 'p' },
  })
  await expect(store.assign(affair.id, other.id, legacy.directory!.revision)).rejects.toThrow(
    'CROSS_WORKSPACE_REASSIGN_FORBIDDEN',
  )
  const claimed = await store.assign(affair.id, owner.id, legacy.directory!.revision)
  expect(claimed.ownerId).toBe(owner.id)
  await profiles.setStatus(owner.id, 'disabled')
  const fresh = { ...affair, id: randomUUID(), ownerId: owner.id }
  await expect(store.save(fresh, 0)).rejects.toThrow('不存在或已停用')
})

it('pauses and resumes an affair, and a stale save cannot lift the pause', async () => {
  const { dir, profiles } = await setup()
  const owner = await profiles.create(input)
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async (id) => {
      const p = await profiles.get(id)
      return p?.status === 'active' ? p.workspaceHome : undefined
    },
  )
  const affair: AffairRecord = {
    id: randomUUID(),
    title: 'Ibex',
    goal: '寄存器入门卡',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    ownerId: owner.id,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  const saved = await store.save(affair, 0)
  const paused = await store.setPaused(affair.id, '你暂停了')
  expect(paused.paused?.reason).toBe('你暂停了')
  const stale = await store.save(
    { ...saved, paused: null, goal: '寄存器入门卡' },
    paused.directory!.revision,
  )
  expect(stale.paused?.reason).toBe('你暂停了')
  expect((await store.setPaused(affair.id, null)).paused ?? null).toBeNull()
})

it('notes a signed change in the affair record without touching anything else', async () => {
  const { dir, profiles } = await setup()
  const owner = await profiles.create(input)
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => owner.workspaceHome,
  )
  const affair: AffairRecord = {
    id: randomUUID(),
    title: 'Ibex',
    goal: '寄存器入门卡',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    ownerId: owner.id,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  await store.save(affair, 0)
  const noted = await store.note(affair.id, '你通过会话（c1）修改了 简报.md')
  expect(noted.research?.log.at(-1)).toBe('你通过会话（c1）修改了 简报.md')
  expect(noted.goal).toBe('寄存器入门卡')
})

it('backs up before migration and keeps minority work paused across repeated loads', async () => {
  const { dir, profiles, projects } = await setup()
  const owner = await profiles.create(input)
  const empty = await profiles.create({ ...input, name: '空' })
  const file = join(dir, 'owners', 'profiles.json')
  const legacy = JSON.stringify({
    version: 1,
    items: [owner, empty].map(({ workspaceHome: _home, ...p }) => p),
  })
  await writeFile(file, legacy)
  // Affairs live in their project's 交办 folder (ADR 0053), so the project must exist.
  const projectA = join(dir, 'project-a')
  await mkdir(projectA)
  const winner: WorkspaceHome = { kind: 'local', path: await realpath(projectA), projectId: 'a' }
  let assigned: WorkspaceHome = winner
  projects.push({ root: projectA, home: winner })
  const affairs = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    async () => projects,
    async () => assigned,
  )
  const record: AffairRecord = {
    id: randomUUID(),
    title: '交办',
    goal: '资料',
    ownerId: owner.id,
    sources: [],
    confirmed: false,
    updated: 0,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  for (let n = 0; n < 2; n++)
    await affairs.save({ ...record, id: randomUUID(), workspaceHome: { kind: 'personal' } }, 0)
  assigned = { kind: 'personal' }
  const minority = await affairs.save(record, 0)
  expect(await profiles.list()).toMatchObject({
    items: [{ workspaceHome: winner }, { workspaceHome: assigned }],
  })
  expect(await readFile(file + '.bak-pre-0047', 'utf8')).toBe(legacy)
  expect(await profiles.get(owner.id)).toMatchObject({ workspaceHome: winner })
  const saved = await affairs.read(record.id)
  expect(saved).toMatchObject({
    workspaceHome: assigned,
    ownerId: owner.id,
    updated: minority.updated,
    paused: { reason: '待指派（迁移）：归属项目与负责 Bot 不一致' },
  })
  await profiles.list()
  expect(await affairs.read(record.id)).toEqual(saved)
  assigned = winner
  await expect(affairs.setPaused(record.id, null)).rejects.toThrow('请先指派')
  await expect(affairs.assign(record.id, owner.id, saved.directory!.revision)).rejects.toThrow(
    'CROSS_WORKSPACE_REASSIGN_FORBIDDEN',
  )
  expect((await affairs.read(record.id)).updated).toBe(minority.updated)
})

it('replays an interrupted archive rename, restores beside a namesake, and expires only managed files', async () => {
  const { dir } = await setup()
  let now = 1000
  const makeProfiles = () =>
    new OwnerProfileService(
      join(dir, 'owners'),
      async () => dir,
      { normalize: async (home) => home, locate: async () => ({ status: 'here', path: dir }) },
      async () => new Map(),
      () => ({ workspacePath: dir, generation: 1 }),
      () => true,
      (_id, commit) => commit(),
      () => now,
      (id) => memory.purgeArchived(id),
      (...args) => affairs.deletionGate(...args),
    )
  const affairs = new AffairDirectoryService(join(dir, 'affairs'), async () => dir)
  let profiles: OwnerProfileService = makeProfiles()
  const memory = new OwnerMemoryService(join(dir, 'owners'), (id) => profiles.location(id))
  const original = await profiles.create(input)
  const id = original.id
  await profiles.setSetting(id, { key: 'doNotDisturb', value: true })
  await profiles.setSetting(id, { key: 'coordinateBackups', value: ['local/codex'] })
  const text = (await profiles.description(id)) + ' 保留原稿'
  await profiles.saveDescription(id, text, (await profiles.descriptionSnapshot(id)).hash)
  await memory.addRule(id, '记住原稿位置')
  expect(await profiles.delete(id, false)).toEqual({ status: 'ready' })
  await profiles.delete(id, true)
  const archive = join(dir, 'Owner', '.deleted-bot-' + id)
  const file = join(dir, 'owners', 'profiles.json')
  const stored = JSON.parse(await readFile(file, 'utf8'))
  const { ino, dev } = await stat(archive)
  await rename(archive, join(dir, 'Owner', original.folder))
  stored.move = { from: original.folder, to: '.deleted-bot-' + id, ino, dev }
  await writeFile(file, JSON.stringify(stored))
  profiles = makeProfiles()
  expect(await profiles.list()).toEqual({ items: [], deletedNames: { [id]: input.name } })
  await expect(profiles.setSetting(id, { key: 'doNotDisturb', value: null })).rejects.toThrow(
    '不存在',
  )
  await expect(memory.addRule(id, '已删除后写入')).rejects.toThrow('不存在')
  expect(await readFile(join(archive, '描述.md'), 'utf8')).toBe(text)
  await profiles.create(input)
  await profiles.restore(id)
  expect(await profiles.get(id)).toMatchObject({
    id,
    doNotDisturb: true,
    runtimeOverride: { coordinateBackups: ['local/codex'] },
    folder: input.name + ' (2)',
    workspaceHome: original.workspaceHome,
  })
  expect(await profiles.description(id)).toBe(text)
  expect((await memory.list(id))[0].text).toBe('记住原稿位置')
  await profiles.delete(id, true)
  await writeFile(join(archive, '用户笔记.txt'), '保留')
  now += 30 * 86400000
  await expect(profiles.restore(id)).rejects.toThrow('到期')
  expect(await profiles.deleted()).toEqual([])
  for (const path of [
    join(archive, '描述.md'),
    join(archive, '记忆.md'),
    join(dir, 'owners', id, 'memory.json'),
    join(dir, 'owners', id, 'memory-audit.jsonl'),
  ])
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(archive, '用户笔记.txt'), 'utf8')).toBe('保留')
  expect((await profiles.list()).deletedNames).toEqual({ [id]: input.name })
})

it('merges concurrent per-field overrides, rejects unsupported slots and restores inheritance independently', async () => {
  const { profiles } = await setup()
  const a = await profiles.create(input)
  const peer = await profiles.create(input)
  await Promise.all([
    profiles.setSetting(a.id, { key: 'coordinateFirst', value: 'local/codex' }),
    profiles.setSetting(a.id, { key: 'coordinateFixed', value: true }),
    profiles.setSetting(a.id, { key: 'webLimit', value: 3 }),
  ])
  await expect(
    profiles.setSetting(a.id, { key: 'coordinateFirst', value: 'host/codex' }),
  ).rejects.toThrow(/Studio 工具/)
  for (const change of [
    { key: 'webLimit', value: 201 },
    { key: 'saveSubdir', value: '../x' },
    { key: 'writableSubdirs', value: ['/x'] },
    { key: 'desk', value: 'local/antigravity' },
  ])
    expect(() => ownerProfileIpc.setSetting.parseArgs([a.id, change])).toThrow()
  expect((await profiles.update(a.id, { ...input, name: '新名字' })).runtimeOverride).toEqual({
    coordinateFirst: 'local/codex',
    coordinateFixed: true,
  })
  await profiles.setSetting(a.id, { key: 'coordinateFixed', value: null })
  await profiles.setSetting(a.id, { key: 'webLimit', value: null })
  expect((await profiles.get(a.id))?.runtimeOverride).toEqual({ coordinateFirst: 'local/codex' })
  expect((await profiles.get(a.id))?.affairOverride).toBeUndefined()
  expect((await profiles.get(peer.id))?.runtimeOverride).toBeUndefined()
})
