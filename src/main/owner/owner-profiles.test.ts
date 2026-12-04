import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import type { AffairRecord } from '../../shared/owner/affair'
import type { OwnerProfileInput } from '../../shared/owner/profile'
import { AffairDirectoryService } from './affair-directory'
import { OwnerProfileService } from './owner-profiles'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { force: true, recursive: true })))
})
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'owner-profiles-'))
  dirs.push(dir)
  const profiles = new OwnerProfileService(join(dir, 'owners'), async () => dir)
  return { dir, profiles }
}
const input: OwnerProfileInput = {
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
    async (id) => (await profiles.get(id))?.status === 'active',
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
    async (id) => (await profiles.get(id))?.status === 'active',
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
    async () => true,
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
