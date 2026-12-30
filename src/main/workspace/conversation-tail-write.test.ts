import { mkdtemp, open, readdir, readFile, rm, truncate } from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  conversationFilePath,
  readConversationBody,
  writeConversationBody,
} from './conversation-body-store'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const { constants } = await import('node:fs')
  // Exercise the tail algorithm on filesystems without reflinks too. A regular
  // exclusive copy provides the same isolated bytes for the truncation checks.
  return {
    ...actual,
    truncate: vi.fn(actual.truncate),
    copyFile: vi.fn<typeof actual.copyFile>((src, dest, mode = 0) =>
      actual.copyFile(
        src,
        dest,
        mode & constants.COPYFILE_FICLONE_FORCE
          ? (mode & ~constants.COPYFILE_FICLONE_FORCE) | constants.COPYFILE_FICLONE
          : mode,
      ),
    ),
  }
})

type Message = { id: string; note?: string; content: { type: string; text: string }[] }
const text = (seed: number, length = 900) =>
  `${seed}字🙂"\\\n\u0001 `.repeat(Math.ceil(length / 10)).slice(0, length)
// More long fields than the former 8192 limit, and more than 8 MiB in total.
const history = (seed: number): Message[] =>
  Array.from({ length: 460 }, (_, i) => ({
    id: `m${i}`,
    ...(i % 50 ? {} : { note: text(i, 5000) }),
    content: Array.from({ length: 20 }, (_, j) => ({
      type: 'tool',
      text: text(seed + i * 20 + j),
    })),
  }))

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-tail-write-'))
  vi.mocked(truncate).mockClear()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const onDisk = async (id: string, suffix = '') =>
  JSON.parse(await readFile(conversationFilePath(dir, id) + suffix, 'utf8')).conversation
async function read(id: string) {
  const result = await readConversationBody(dir, id, null, { deferText: true })
  if (result.status !== 'ok') throw Error('missing primary')
  return result.conversation as { messages: Message[] } & Record<string, unknown>
}
/** Save as the merge does: untouched messages stay file ranges. */
async function save(id: string, change: (messages: Message[]) => Message[], title = 't') {
  const current = await read(id)
  await writeConversationBody(
    dir,
    id,
    null,
    { ...current, title, messages: change(current.messages) },
    current,
  )
}

it('rewrites only the tail, and matches a full write for edits anywhere in the history', async () => {
  const added = (n: number): Message => ({ id: 'new', content: [{ type: 'text', text: text(n) }] })
  const edits: [string, (m: Message[]) => Message[], boolean][] = [
    ['first streamed save', (m) => m, false],
    ['append', (m) => [...m, added(1)], true],
    ['grow the last reply', (m) => [...m.slice(0, -1), { ...added(2), note: text(3, 9000) }], true],
    ['edit the middle', (m) => m.map((x, i) => (i === 300 ? { ...added(5), id: x.id } : x)), true],
    ['delete the middle', (m) => m.filter((_, i) => i !== 250), true],
    ['swap', (m) => [...m.slice(0, 200), m[201]!, m[200]!, ...m.slice(202)], true],
    ['edit the start', (m) => [added(6), ...m.slice(1)], false],
    ['append again', (m) => [...m, { ...added(7), id: 'new2' }], true],
  ]
  let expected = history(1)
  await writeConversationBody(dir, 'c', null, { id: 'c', title: 't', messages: expected })
  for (const [name, change, tailOnly] of edits) {
    const before = await readFile(conversationFilePath(dir, 'c'), 'utf8')
    vi.mocked(truncate).mockClear()
    expected = change(expected)
    await save('c', change, name)
    const saved = await onDisk('c')
    // Compare serialized messages: a deep diff of this many strings is slow.
    expect({ ...saved, messages: undefined }, name).toEqual({ id: 'c', title: name })
    expect(JSON.stringify(saved.messages) === JSON.stringify(expected), name).toBe(true)
    expect((await readFile(conversationFilePath(dir, 'c') + '.bak', 'utf8')) === before, name).toBe(
      true,
    )
    expect(vi.mocked(truncate).mock.calls.length, name).toBe(tailOnly ? 1 : 0)
  }
  expect((await readdir(dir)).filter((file) => file.endsWith('.tmp'))).toEqual([])
}, 120_000)

it('keeps saving only the tail while two long conversations alternate', async () => {
  const add = (m: Message[]) => [...m, { id: `n${m.length}`, content: [] }]
  for (const [id, seed] of [
    ['a', 1],
    ['b', 90_000],
  ] as const) {
    await writeConversationBody(dir, id, null, { id, messages: history(seed) })
    await save(id, add)
  }
  vi.mocked(truncate).mockClear()
  for (const id of ['a', 'b', 'a', 'b']) await save(id, add)
  expect(truncate).toHaveBeenCalledTimes(4)
  for (const [id, seed] of [
    ['a', 1],
    ['b', 90_000],
  ] as const) {
    const { messages } = await onDisk(id)
    expect(messages).toHaveLength(463)
    expect(JSON.stringify(messages.slice(0, 460)) === JSON.stringify(history(seed))).toBe(true)
  }
}, 120_000)

it('rejects the save and keeps both files when history changes after the merge read', async () => {
  await writeConversationBody(dir, 'c', null, { id: 'c', messages: history(1) })
  await save('c', (m) => m)
  const path = conversationFilePath(dir, 'c')
  const current = await read('c')
  const backup = await readFile(path + '.bak', 'utf8')
  const handle = await open(path, 'r+')
  await handle.write('"', 3 * 1024 * 1024)
  await handle.close()
  const damaged = await readFile(path, 'utf8')
  await expect(
    writeConversationBody(dir, 'c', null, { ...current, title: 'x' }, current),
  ).rejects.toThrow('文件已变化')
  expect(await readFile(path, 'utf8')).toBe(damaged)
  expect(await readFile(path + '.bak', 'utf8')).toBe(backup)
}, 120_000)

it.each(['copyFile', 'truncate'] as const)(
  'writes the complete file when %s is unsupported',
  async (operation) => {
    await writeConversationBody(dir, 'c', null, { id: 'c', messages: history(1) })
    await save('c', (m) => m)
    const step = vi.mocked(fsPromises[operation])
    step.mockClear()
    step.mockRejectedValueOnce(Error('unsupported'))
    await save('c', (m) => m.slice(0, -1), 'full')
    const saved = await onDisk('c')
    expect(step).toHaveBeenCalled()
    expect(saved.title).toBe('full')
    expect(JSON.stringify(saved.messages) === JSON.stringify(history(1).slice(0, -1))).toBe(true)
  },
  120_000,
)
