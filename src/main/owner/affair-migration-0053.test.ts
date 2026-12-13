import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import type { WorkspaceHome } from '../../shared/owner/affair'
import { migrateLegacyAffairs } from './affair-migration-0053'
import { AffairDirectoryService } from './affair-directory'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function legacyAffair(legacy: string, folder: string, home?: WorkspaceHome) {
  const id = randomUUID()
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, '.owner.json'),
    JSON.stringify({ record: { id, ...(home ? { workspaceHome: home } : {}) } }),
  )
  await writeFile(join(folder, '事务.md'), '# 旧交办')
  const stat = await lstat(folder)
  await mkdir(legacy, { recursive: true })
  await writeFile(join(legacy, id), JSON.stringify({ path: folder, ino: stat.ino, dev: stat.dev }))
  return id
}

it('moves every legacy affair into its project once, keeps a backup and reports what failed', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'affair-migration-')))
  dirs.push(root)
  const personal = join(root, '我的空间')
  const site = join(root, 'site')
  await mkdir(site)
  const legacy = join(root, 'userData', 'owner-directories')
  const siteHome: WorkspaceHome = { kind: 'local', path: site }
  const gone: WorkspaceHome = { kind: 'local', path: join(root, 'gone') }
  const mine = await legacyAffair(legacy, join(personal, 'Owner 事务', '调研'))
  const project = await legacyAffair(legacy, join(personal, 'Owner 事务', '站点'), siteHome)
  const lost = await legacyAffair(legacy, join(root, 'chosen', '丢失'), gone)
  await writeFile(join(legacy, project + '.pending.json'), '{"pending":true}')
  await writeFile(join(legacy, 'preferences.json'), '{}')
  const projectRoot = async (home: WorkspaceHome | undefined) => {
    if (!home || home.kind === 'personal') return personal
    if (home.kind === 'local' && home.path === site) return site
    throw Error('找不到交办所属的项目目录')
  }
  const run = () => migrateLegacyAffairs({ legacy, projectRoot, personal: async () => personal })
  const entries = await run()
  expect(Object.fromEntries(entries.map((e) => [e.id, e.result]))).toEqual({
    [mine]: 'moved',
    [project]: 'moved',
    [lost]: 'failed',
  })
  expect(await readFile(join(personal, '交办', '调研', '事务.md'), 'utf8')).toBe('# 旧交办')
  expect(await readFile(join(site, '交办', '站点', '.owner.pending.json'), 'utf8')).toContain(
    'pending',
  )
  // The emptied old folder is gone; the failed affair stays where it was, to be retried.
  expect(await lstat(join(personal, 'Owner 事务')).catch(() => null)).toBeNull()
  expect(await lstat(join(root, 'chosen', '丢失', '.owner.json'))).toBeTruthy()
  expect((await readdir(legacy)).sort()).toEqual([lost, 'preferences.json'].sort())
  expect((await readdir(legacy + '.bak-pre-0053')).length).toBe(5)
  // Running again moves nothing twice.
  const again = await run()
  expect(again.map((e) => e.result)).toEqual(['failed'])
  expect(await readdir(join(personal, '交办'))).toEqual(['调研'])
})

it('migrates before the service lists, so moved affairs are read from their project', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'affair-migration-')))
  dirs.push(root)
  const personal = join(root, '我的空间')
  await mkdir(personal)
  const legacy = join(root, 'owner-directories')
  const before = new AffairDirectoryService(legacy, async () => personal)
  // Write one affair the pre-0053 way: a real journal in 我的空间/Owner 事务 plus a binding.
  const saved = await before.save(
    {
      id: randomUUID(),
      title: '旧事',
      goal: '资料',
      sources: [],
      confirmed: false,
      updated: 0,
      attempt: null,
      run: null,
      issue: '',
      result: null,
      method: null,
      research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
    },
    0,
  )
  const old = join(personal, 'Owner 事务', '旧事')
  await mkdir(join(personal, 'Owner 事务'))
  await rm(old, { recursive: true, force: true })
  await rename(saved.directory!.path, old)
  const stat = await lstat(old)
  await writeFile(
    join(legacy, saved.id),
    JSON.stringify({ path: old, ino: stat.ino, dev: stat.dev }),
  )
  const after = new AffairDirectoryService(
    join(root, 'affairs'),
    async () => personal,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    legacy,
  )
  const { items, errors } = await after.list()
  expect(errors).toEqual([])
  expect(items.map((a) => [a.id, a.directory!.path])).toEqual([
    [saved.id, join(personal, '交办', '旧事')],
  ])
})
