import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rename, link, symlink, writeFile, unlink, mkdir } from 'node:fs/promises'
import { capabilitySkeleton } from '../../shared/custom-capability/capability-skeleton'
import {
  definitionPath,
  fingerprint,
  readDefinition,
  readDefinitionBytes,
  recoverDefinition,
  replaceDefinition,
  writeFiles,
} from './capability-definition'
import { fixture } from './test-fixture'

const inject = vi.hoisted(() => ({ remaining: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args)
      if (inject.remaining > 0) {
        inject.remaining--
        await fs.appendFile(args[0], '!')
      }
      return file
    },
  }
})
const files = () =>
  new Map(Object.entries(capabilitySkeleton('demo', 'Demo')).map(([k, v]) => [k, Buffer.from(v)]))
it('hashes path, length and content independently of traversal order', () => {
  const original = files()
  const hash = fingerprint(original).hash
  const copy = new Map([...original].reverse())
  expect(fingerprint(copy).hash).toBe(hash)
  copy.set('extra.js', Buffer.from(''))
  expect(fingerprint(copy).hash).not.toBe(hash)
  copy.delete('extra.js')
  const html = copy.get('main.html')!
  copy.delete('main.html')
  expect(fingerprint(copy).hash).not.toBe(hash)
  copy.set('other.html', html)
  expect(fingerprint(copy).hash).not.toBe(hash)
  copy.delete('other.html')
  copy.set('main.html', Buffer.alloc(html.length))
  expect(fingerprint(copy).hash).not.toBe(hash)
})
it('rejects id mismatch, unknown versions, hidden, linked and unsupported files', async () => {
  const { root } = await fixture()
  await writeFiles(root, files())
  await expect(readDefinition(root, 'other')).rejects.toThrow(/ID/)
  await writeFile(join(root, '.DS_Store'), '')
  await readDefinition(root, 'demo')
  for (const name of ['.hide', 'bad.exe', 'soft.js', 'hard.js']) {
    const path = join(root, name)
    if (name === 'soft.js') await symlink('main.html', path)
    else if (name === 'hard.js') await link(join(root, 'main.html'), path)
    else await writeFile(path, '')
    await expect(readDefinition(root, 'demo')).rejects.toThrow()
    await unlink(path)
  }
  await writeFile(join(root, 'capability.json'), '{"schemaVersion":2}')
  await expect(readDefinition(root, 'demo')).rejects.toThrow('需要更新 Studio')
})
it('retries an inode changed during read and fails after three unstable attempts', async () => {
  const { root } = await fixture()
  await writeFile(join(root, 'test.txt'), 'one')
  inject.remaining = 1
  expect((await readDefinitionBytes(root)).files.get('test.txt')?.toString()).toBe('one!')
  inject.remaining = 3
  await expect(readDefinitionBytes(root)).rejects.toThrow('changing')
})
it('rolls back when publication fails after moving the original', async () => {
  const { root } = await fixture()
  const dir = definitionPath(root, 'demo')
  await mkdir(dir, { recursive: true })
  await writeFiles(dir, files())
  const old = await readDefinition(dir, 'demo')
  let calls = 0
  await expect(
    replaceDefinition(
      root,
      'demo',
      files().set('main.html', Buffer.from('new')),
      old.hash,
      () => {
        if (++calls === 2) throw Error('publication failed')
      },
      join(root, 'journal.json'),
    ),
  ).rejects.toThrow('publication failed')
  expect((await readDefinition(dir, 'demo')).hash).toBe(old.hash)
})

it('recovers an interrupted directory publication without touching unregistered staging names', async () => {
  const { root, user } = await fixture()
  const target = definitionPath(root, 'demo')
  await mkdir(target, { recursive: true })
  await writeFiles(target, files())
  const { hash } = await readDefinition(target, 'demo')
  const token = randomUUID()
  const other = join(target, '..', '.create-' + randomUUID())
  await mkdir(other)
  await rename(target, join(target, '..', '.previous-' + token))
  await writeFile(user, JSON.stringify({ id: 'demo', token, previous: hash, next: hash }))
  await recoverDefinition(root, user)
  expect((await readDefinition(target, 'demo')).hash).toBe(hash)
  await writeFile(join(other, 'untouched.txt'), 'ok')
})
