import { expect, it } from 'vitest'
import type { FixedSpaces } from '../../shared/ipc/workspace-state'
import type { HomeLocation } from '../../shared/owner/affair'
import { affairHomes } from './affair-homes'

const spaces: FixedSpaces = {
  version: 1,
  personal: { workspacePath: '/u/我的空间', projectId: 'me' },
  company: { workspacePath: '/u/公司A', projectId: 'co-a' },
  legacyDefaultPath: '',
}
const found: Array<[string | null, string | null]> = []
const homes = affairHomes({
  spaces: () => spaces,
  resolve: async (p) => {
    if (p.startsWith('/outside')) throw Error('工作区路径不在用户主目录下')
    return p.replace(/\/$/, '')
  },
  projectId: async (p) => 'id:' + p,
  find: async (path, projectId): Promise<HomeLocation> => {
    found.push([path, projectId])
    return projectId === 'id:/u/moved' ? { status: 'moved', path: '/u/new' } : { status: 'missing' }
  },
})

it('stores a chosen folder by real path and project id; My Space and the company by identity', async () => {
  expect(await homes.normalize({ kind: 'local', path: '/u/site/' })).toEqual({
    kind: 'local',
    path: '/u/site',
    projectId: 'id:/u/site',
    label: 'site',
  })
  expect(await homes.normalize({ kind: 'local', path: '/u/我的空间' })).toEqual({
    kind: 'personal',
  })
  expect(await homes.normalize({ kind: 'local', path: '/u/公司A' })).toEqual({
    kind: 'company',
    projectId: 'co-a',
    label: '公司A',
  })
  await expect(homes.normalize({ kind: 'local', path: '/outside/x' })).rejects.toThrow('主目录')
  // Only the company bound now can be chosen.
  await expect(homes.normalize({ kind: 'company', projectId: 'co-b' })).rejects.toThrow('当前绑定')
})

it('locates homes: My Space and every company are here; projects are looked up by id', async () => {
  expect(await homes.locate({ kind: 'personal' })).toEqual({ status: 'here', path: '/u/我的空间' })
  expect(await homes.locate({ kind: 'company', projectId: 'co-a' })).toEqual({
    status: 'here',
    path: '/u/公司A',
  })
  // A company bound before keeps its affairs under its own name: replaced, not lost.
  expect(await homes.locate({ kind: 'company', projectId: 'co-old' })).toEqual({ status: 'here' })
  expect(await homes.locate({ kind: 'local', path: '/u/old', projectId: 'id:/u/moved' })).toEqual({
    status: 'moved',
    path: '/u/new',
  })
  expect(found).toContainEqual([null, 'co-old'])
  expect(found).toContainEqual(['/u/old', 'id:/u/moved'])
})
