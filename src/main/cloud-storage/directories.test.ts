import { it, expect, vi } from 'vitest'
import { browse, colabPath, locate, resolveBinding } from './directories'
import { folder } from './fixture.test-support'
import type { CloudStorageProvider } from './provider'
import { formatColab } from '../../shared/cloud-storage'
const disk = folder('disk'),
  studio = folder('Studio', 'disk'),
  project = folder('work', 'Studio')
const profile = { accountKey: 'me', rootName: 'Studio', rootId: null, alias: 'Drive' }
function provider(): CloudStorageProvider {
  const all = [disk, studio, project]
  return {
    kind: 'google-drive',
    capabilities: new Set(),
    identity: vi.fn(),
    trash: vi.fn(),
    media: vi.fn(),
    allocate: vi.fn(),
    initiate: vi.fn(),
    send: vi.fn(),
    createFolder: vi.fn(),
    stat: async (id) => all.find((f) => f.id === (id === 'root' ? 'disk' : id))!,
    list: async (parent, _token, name) => ({
      files: all.filter((f) => f.parents.includes(parent) && (!name || f.name === name)),
      incomplete: false,
    }),
  }
}
it('uses live MyDrive parents and refuses ambiguous and incomplete paths', async () => {
  const p = provider()
  expect(await colabPath(p, 'work')).toBe('/content/drive/MyDrive/Studio/work')
  p.list = async () => ({ files: [project, { ...project, id: 'other' }], incomplete: false })
  await expect(colabPath(p, 'work')).rejects.toMatchObject({ code: 'unmapped' })
  p.stat = async (id) => (id === 'root' ? disk : folder(id, id))
  await expect(colabPath(p, 'work')).rejects.toMatchObject({ code: 'unmapped' })
})
it('escapes python strings and builds the requested paths', () => {
  const snippet = formatColab('/content/drive/MyDrive/a"\\\nb')
  expect(snippet).toContain(JSON.stringify('/content/drive/MyDrive/a"\\\nb'))
  for (const term of ['datasets', 'weights', 'exports', "drive.mount('/content/drive')"])
    expect(snippet).toContain(term)
})
it('never claims same-name projects or guesses a root when multiple match', async () => {
  const p = provider()
  await expect(
    resolveBinding(
      p,
      profile,
      { action: 'bind', create: 'work', requestId: crypto.randomUUID() },
      () => {},
    ),
  ).rejects.toMatchObject({ code: 'ambiguous', candidates: [project] })
  p.list = async () => ({ files: [studio, { ...studio, id: 'copy' }], incomplete: false })
  await expect(locate(p, profile, undefined, { scope: 'studio' })).rejects.toMatchObject({
    code: 'ambiguous',
  })
  expect(p.createFolder).not.toHaveBeenCalled()
})
it('traverses beyond empty pages, skips shortcut cycles and deduplicates IDs', async () => {
  const p = provider()
  const weight = {
    ...folder('file', 'work'),
    name: 'MODEL.safetensors',
    mimeType: 'application/octet-stream',
  }
  p.list = async (parent, token) =>
    parent === 'Studio'
      ? token
        ? { files: [project, project], incomplete: false }
        : { files: [], next: 'more', incomplete: false }
      : {
          files: [weight, weight, { ...studio, mimeType: 'application/vnd.google-apps.shortcut' }],
          incomplete: false,
        }
  const result = await browse(p, { action: 'search', type: 'weights', name: 'model' }, 'Studio')
  expect(result.files).toEqual([weight])
  expect(
    (await browse(p, { action: 'search', type: 'weights', name: 'work' }, 'Studio')).files,
  ).toEqual([weight])
  expect(result.incomplete).toBe(false)
})
it('stops repeating tokens and reports partial Drive responses', async () => {
  const p = provider()
  p.list = async () => ({ files: [], next: 'same', incomplete: true })
  expect(await browse(p, { action: 'list' }, 'disk')).toMatchObject({ incomplete: true, files: [] })
})

import { fixture, fakeDrive } from './fixture.test-support'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { DriveProvider } from './google/drive-provider'
import { CloudStorageService } from './service'
it('isolates persistent bindings by physical directory, validates scope and never requests media', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    const scope = {
      root: f.root,
      directory: workspaceDirectoryIdentity(f.root)!,
      current: () => true,
    }
    const input = { action: 'bind' as const, folderId: 'external', requestId: crypto.randomUUID() }
    expect(
      await f.service.bind(input, f.service.revision, { ...scope, current: () => false }),
    ).toMatchObject({ code: 'workspace' })
    expect(await f.service.bind(input, f.service.revision, scope)).toMatchObject({
      ok: true,
      status: { binding: 'external' },
    })
    await f.service.stop()
    const service = new CloudStorageService(f.directory, f.credentials, vi.fn())
    try {
      const view = { action: 'list' as const, scope: 'workspace' as const }
      expect(await service.query(view, undefined, scope)).toMatchObject({
        ok: true,
        status: { binding: 'external' },
      })
      expect(
        await service.query(view, undefined, { ...scope, directory: 'replacement' }),
      ).toMatchObject({ code: 'unbound' })
      expect(await service.query({ ...view, folderId: 'work' }, undefined, scope)).toMatchObject({
        code: 'forbidden',
      })
      expect(
        await service.bind(
          { action: 'bind', unbind: true, requestId: crypto.randomUUID() },
          service.revision,
          scope,
        ),
      ).toMatchObject({ ok: true, status: { binding: undefined } })
      expect(
        send.mock.calls.every(
          ([url, init]) => !url.includes('alt=media') && !init?.method?.includes('DELETE'),
        ),
      ).toBe(true)
    } finally {
      await service.stop()
    }
  } finally {
    await f.close()
    vi.unstubAllGlobals()
  }
})
it('escapes Drive query names and strips unknown properties', async () => {
  const send = fakeDrive()
  try {
    const provider = new DriveProvider('temporary', new AbortController().signal)
    await provider.list('disk', undefined, "a'b\\c")
    const url = new URL(send.mock.calls[0][0])
    expect(url.searchParams.get('q')).toBe(
      "'disk' in parents and trashed = false and name = 'a\\'b\\\\c'",
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

it('creates only on explicit request and reads back both folder IDs; concurrent duplicates stop binding', async () => {
  const p = provider()
  const folders: ReturnType<typeof folder>[] = []
  p.list = async (parent, _token, name) => ({
    files: folders.filter((f) => f.parents.includes(parent) && f.name === name),
    incomplete: false,
  })
  p.createFolder = async (parent, name) => {
    const f = folder(name, parent)
    folders.push(f)
    return f
  }
  const input = { action: 'bind' as const, create: 'new', requestId: crypto.randomUUID() }
  await expect(resolveBinding(p, profile, input, () => {})).resolves.toMatchObject({
    rootId: 'Studio',
    folder: { id: 'new' },
  })
  expect(folders).toHaveLength(2)
  folders.length = 0
  p.createFolder = async (parent, name) => {
    const f = folder(name, parent)
    folders.push(f, { ...f, id: 'raced' })
    return f
  }
  await expect(resolveBinding(p, profile, input, () => {})).rejects.toMatchObject({
    code: 'ambiguous',
  })
})
it('uses opaque single-query cursors and keeps subsequent pages readable', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    const query = () => f.service.query({ action: 'list' })
    await query()
    send
      .mockResolvedValueOnce(Response.json(disk))
      .mockResolvedValueOnce(Response.json({ files: [studio], nextPageToken: 'google-internal' }))
    const page = await query()
    expect(page).toMatchObject({ ok: true, cursor: expect.any(String) })
    expect(JSON.stringify(page)).not.toContain('google-internal')
    if (!page.ok) throw Error('missing')
    expect(await f.service.query({ action: 'search', cursor: page.cursor })).toMatchObject({
      code: 'cursor',
    })
    expect(await f.service.query({ action: 'list', cursor: page.cursor })).toMatchObject({
      ok: true,
    })
    expect(await f.service.query({ action: 'list', cursor: page.cursor })).toMatchObject({
      code: 'cursor',
    })
  } finally {
    vi.unstubAllGlobals()
    await f.close()
  }
})
