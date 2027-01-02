import { it, expect, afterEach, beforeEach } from 'vitest'
import {
  mkdir,
  symlink,
  writeFile,
  mkdtemp,
  rm,
  readFile,
  realpath,
  unlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { frontendInput, type FrontendInput } from '../../shared/ipc/project-frontends'
import { bindSpaceSource, spaceDenial } from '../agent-core/tools/space-source-protection'
import { ProjectFrontendsService } from './project-frontends-service'
let root: string
const service = new ProjectFrontendsService()
const send = (input: FrontendInput) =>
  service.request({ kind: 'local', path: root }, frontendInput.parse(input), () => true)
const create = { action: 'create', revision: null, path: 'web/demo.html', template: true } as const
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'frontend-test-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('serializes revisions, creates exclusively and removes only the reference', async () => {
  const [a, b] = await Promise.all([send(create), send({ ...create, path: 'other.html' })])
  expect(b).toHaveProperty('error')
  if (!('entries' in a)) throw Error(JSON.stringify(a))
  const id = a.entries[0].id
  const file = join(root, create.path)
  const removed = await send({ action: 'remove', id, revision: a.revision })
  expect(removed).toMatchObject({ entries: [] })
  if (!('revision' in removed)) throw Error()
  expect(await send({ ...create, revision: removed.revision })).toHaveProperty('error')
  expect(await readFile(file, 'utf8')).toContain('新页面')
  await send({
    action: 'register',
    revision: removed.revision,
    entry: { kind: 'html', path: create.path },
  })
  await unlink(file)
  expect(await send({ action: 'list' })).toMatchObject({ missing: [expect.any(String)] })
})
it('keeps protected app source under the existing special agent policy', async () => {
  const release = bindSpaceSource(() => root)
  try {
    const path = '应用/web/demo.html'
    expect(await send({ ...create, path })).toEqual({ error: spaceDenial })
    await expect(readFile(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await send(create)).toHaveProperty('entries')
  } finally {
    release()
  }
})
it('does not follow links or overwrite malformed metadata', async () => {
  for (const path of ['/a.html', '../a.html', 'a/../b.html', 'x.js', 'C:\\x.html'])
    expect(frontendInput.safeParse({ ...create, path }).success).toBe(false)
  for (const url of ['file:///a', 'https://me:secret@test.test'])
    expect(
      frontendInput.safeParse({
        action: 'register',
        entry: { kind: 'url', url, name: 'x' },
        revision: null,
      }).success,
    ).toBe(false)
  await symlink(tmpdir(), join(root, 'web'))
  expect(await send(create)).toHaveProperty('error')
  const dir = join(root, '.cclink-studio')
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'frontends.json')
  await writeFile(file, 'broken')
  expect(await send(create)).toHaveProperty('error')
  expect(await readFile(file, 'utf8')).toBe('broken')
  await unlink(file)
  await symlink(join(root, 'x'), file)
  expect(await send({ action: 'list' })).toHaveProperty('error')
})
it('skips ignored trees, finds pages beyond 200 and aborts on activation change', async () => {
  for (const dir of ['.hidden', 'node_modules', 'dist']) {
    await mkdir(join(root, dir))
    await writeFile(join(root, dir, 'x.html'), '')
  }
  expect(await send({ action: 'scan' })).toEqual({ paths: [], truncated: false })
  await Promise.all(Array.from({ length: 201 }, (_, i) => writeFile(join(root, i + '.htm'), '')))
  const scan = await send({ action: 'scan' })
  expect(scan).toHaveProperty('truncated', false)
  if ('paths' in scan) expect(scan.paths).toHaveLength(201)
  let checks = 0
  expect(
    await service.request({ kind: 'local', path: root }, { action: 'scan' }, () => ++checks < 10),
  ).toHaveProperty('error')
})

it('registers a selection atomically without touching files or allowing stale writes', async () => {
  await Promise.all(['a.html', 'b.html'].map((path) => writeFile(join(root, path), 'source')))
  const batch = { action: 'registerHtml', revision: null, paths: ['a.html', 'b.html'] } as const
  const paths = [...batch.paths]
  expect(await send({ ...batch, paths: [...paths, 'gone.html'] })).toHaveProperty('error')
  expect(await send({ action: 'list' })).toMatchObject({ entries: [], revision: null })
  expect(await send({ ...batch, paths })).toMatchObject({
    entries: paths.map((path) => ({ path })),
  })
  expect(await send({ ...batch, paths })).toHaveProperty('error')
  expect(await readFile(join(root, 'a.html'), 'utf8')).toBe('source')
  expect(frontendInput.safeParse({ ...batch, paths: ['../x.html'] }).success).toBe(false)
})
