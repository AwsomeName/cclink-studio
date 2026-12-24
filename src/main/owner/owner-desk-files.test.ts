import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolveProjectedSymlinkTarget } from '../fs/projected-realpath'
import {
  canonicalDeskFiles,
  deskPathAccess,
  deskReadRevoked,
  searchableDeskRoots,
} from './owner-desk-files'

it('preserves private, peer and owned grants under spelling variants on folded platforms', () => {
  const workspace = join(tmpdir(), 'workspace')
  const root = join(workspace, 'Owner 事务')
  const files = {
    workspace,
    deniedRoots: [root, join(workspace, 'Owner')],
    readRoots: [join(root, 'Café')],
  }
  const folded = process.platform === 'darwin' || process.platform === 'win32'
  expect(deskPathAccess(files, join(workspace, 'owner 事务', 'peer'))).toBe(
    folded ? 'deny' : 'write',
  )
  expect(deskPathAccess(files, join(workspace, 'owner', 'notes'))).toBe(folded ? 'deny' : 'write')
  expect(deskPathAccess(files, join(root, 'CAFE\u0301', 'report'), 'lexical')).toBe(
    folded ? 'read' : 'deny',
  )
  expect(deskPathAccess(files, join(root, 'CAFE\u0301', 'report'))).toBe('deny')
  expect(deskPathAccess(files, join(tmpdir(), 'WORKSPACE', 'file'))).toBe('deny')
  files.deniedRoots.push(join(root, 'CAFÉ'))
  expect(deskPathAccess(files, join(root, 'Café', 'report'))).toBe(folded ? 'deny' : 'read')
})

it('resolves every grant and private exclusion against the existing physical parent before matching', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'owner-grants-')))
  try {
    const physical = join(dir, 'space'),
      alias = join(dir, 'linked-space')
    await mkdir(physical)
    await symlink(physical, alias, 'dir')
    expect(await resolveProjectedSymlinkTarget(alias)).toBe(physical)
    expect(await resolveProjectedSymlinkTarget(join(alias, 'new', 'file'))).toBe(
      join(physical, 'new', 'file'),
    )
    const files = await canonicalDeskFiles(alias, alias, join(alias, 'profile'), {
      readRoots: [join(alias, 'reports', 'own'), join(physical, 'Owner', 'private')],
      deniedRoots: [join(alias, 'reports', 'peer')],
    })
    expect(files.workspace).toBe(physical)
    expect(files.readRoots).toEqual([join(physical, 'reports', 'own')])
    // The project's own 交办 folder is Studio's; a Bot reads only its granted affairs (ADR 0053).
    for (const path of ['reports/peer', 'Owner', '交办', 'profile']) {
      expect(files.deniedRoots).toContain(join(physical, path))
      expect(deskPathAccess(files, join(physical, path, 'future'))).toBe('deny')
    }
    expect(deskPathAccess(files, join(physical, 'reports/own/report'))).toBe('read')
    expect(deskPathAccess(files, join(physical, 'draft'))).toBe('write')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('distinguishes redundant denials from revoked read access', () => {
  const workspace = join(tmpdir(), 'revocation-workspace')
  const root = join(workspace, '交办')
  const own = join(root, 'own')
  const outside = join(tmpdir(), 'revocation-outside')
  const desk = (readRoots: string[], deniedRoots: string[]) => ({
    workspace,
    readRoots,
    deniedRoots,
  })
  const previous = desk([own], [root])

  expect(deskReadRevoked(previous, previous)).toBe(false)
  // Redundant denial below an already denied tree.
  expect(deskReadRevoked(previous, desk([own], [root, join(root, 'peer')]))).toBe(false)
  // A new grant inside a denied tree only adds access.
  expect(deskReadRevoked(previous, desk([own, join(root, 'new')], [root]))).toBe(false)
  // A redundant ancestor denial does not override the deeper grant.
  expect(deskReadRevoked(desk([own], [root, join(root, 'peer')]), previous)).toBe(false)

  // Reassignment, with or without an explicit denial.
  expect(deskReadRevoked(previous, desk([], [root]))).toBe(true)
  expect(deskReadRevoked(previous, desk([], [root, own]))).toBe(true)
  // A denial inside or exactly on a readable tree.
  expect(deskReadRevoked(previous, desk([own], [root, join(own, 'secret')]))).toBe(true)
  expect(deskReadRevoked(previous, desk([own], [root, own]))).toBe(true)
  // Independent protected directories, inside and outside the project.
  expect(deskReadRevoked(previous, desk([own], [root, join(workspace, 'private')]))).toBe(true)
  expect(deskReadRevoked(previous, desk([own], [root, outside]))).toBe(true)
  // A new ancestor denial removes access around the retained grant.
  expect(deskReadRevoked(desk([own], []), previous)).toBe(true)
})

it('suggests only search roots without protected records', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'owner-search-roots-')))
  try {
    const root = join(workspace, '交办')
    for (const path of ['src', 'mixed/private', '交办/own', '交办/peer'])
      await mkdir(join(workspace, path), { recursive: true })
    const roots = await searchableDeskRoots(
      {
        workspace,
        readRoots: [join(root, 'own')],
        deniedRoots: [root, join(workspace, 'mixed', 'private')],
      },
      workspace,
    )
    expect(roots.sort()).toEqual([join(workspace, 'src'), join(root, 'own')].sort())
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
