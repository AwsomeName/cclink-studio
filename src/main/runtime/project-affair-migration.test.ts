import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, realpath, rm, writeFile, stat, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { FileService } from '../fs/file-service'
import { HistoryReader } from '../history/history-reader'
import { ProjectAffairBinding } from '../project-affair/project-affair-binding'
import type { ProjectAffairSnapshot } from '../../shared/project-affair/project-affair'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))
let root: string, legacy: string, destination: string, service: HistoryReader, files: FileService
let a: ProjectAffairSnapshot, b: ProjectAffairSnapshot
const restart = () => new ProjectAffairBinding({ files, service, storePath: legacy })
function record(task: ProjectAffairSnapshot, current: string) {
  const { path: taskPath, id: taskId } = task
  return {
    [JSON.stringify([root, taskPath, taskId])]: {
      root,
      taskPath,
      taskId,
      current,
      conversationIds: [current + '-old', current],
      baseline: taskId,
    },
  }
}
beforeEach(async () => {
  root = profile.path = await realpath(await mkdtemp(join(tmpdir(), 'studio-affair-import-')))
  legacy = join(root, 'work-task-sessions.json')
  destination = join(root, 'project-affair-sessions.json')
  files = new FileService({ getActiveWorkspace: () => root })
  service = new HistoryReader(files)
  const binding = restart()
  const create = (title: string) =>
    binding.withRoot(root, () =>
      binding.affairFiles.create(root, { root, title, goal: '目标', acceptance: '验收' }),
    )
  a = await create('甲')
  b = await create('乙')
})
afterEach(async () => {
  await rm(root, { force: true, recursive: true })
})

it('imports only affairs, preserves all conversation ids and never replays a stale binding after rename', async () => {
  const short = { ...a, path: join(root, 'a.work.md') }
  const raw = JSON.stringify({
    version: 2,
    tasks: { ...record(a, 'chat'), ...record(short, 'work') },
  })
  await writeFile(legacy, raw)
  const binding = restart()
  expect(await binding.referencedConversationIds()).toEqual(
    new Set(['chat', 'chat-old', 'work', 'work-old']),
  )
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await binding.getSession(a)).toBe('chat')
  expect(await binding.hasConversation('chat-old')).toBe(true)
  expect(Object.keys(JSON.parse(await readFile(destination, 'utf8')).tasks)).toEqual(
    Object.keys(record(a, 'chat')),
  )
  expect((await stat(destination)).mode & 0o777).toBe(0o600)
  await expect(binding.bindSession(b, root, 'work')).rejects.toThrow('另一项任务')
  await binding.bindSession(a, root, 'new')
  const moved = join(root, '交办', '改名')
  await rename(dirname(a.path), moved)
  const renamed = await binding.withRoot(root, () =>
    binding.affairFiles.read(root, join(moved, '事务.md')),
  )
  expect(await binding.withRoot(root, () => binding.getSession(renamed))).toBe('new')
  const saved = await readFile(destination, 'utf8')
  const next = restart()
  expect(await next.getSession(renamed)).toBe('new')
  expect(await next.hasConversation('chat-old')).toBe(true)
  expect(await readFile(destination, 'utf8')).toBe(saved)
  expect(await readFile(legacy, 'utf8')).toBe(raw)
  expect(await next.hasConversation('work')).toBe(true)
  await expect(
    next.prepareRun({ conversationId: 'work', workspacePath: root, runId: 'r' }),
  ).rejects.toThrow('仅供查看')
  expect(await readFile(legacy, 'utf8')).toBe(raw)
  await writeFile(legacy, '{broken')
  await expect(next.referencedConversationIds()).rejects.toThrow()
  const recovered = restart()
  expect(await recovered.getSession(renamed)).toBe('new')
  expect(
    (await recovered.prepareRun({ conversationId: 'chat-old', workspacePath: root, runId: 'r' }))
      ?.policy.origin,
  ).toEqual('affair-discussion')
})

it('keeps partial imports through invalid legacy data and resumes without overwriting newer sessions', async () => {
  await writeFile(destination, JSON.stringify({ version: 2, tasks: record(a, 'new') }))
  await writeFile(destination + '.tmp', '{partial')
  await writeFile(legacy, '{broken')
  const binding = restart()
  expect(await binding.getSession(a)).toBe('new')
  expect(await binding.getSession(b)).toBeNull()
  expect(await readFile(legacy, 'utf8')).toBe('{broken')
  const raw = JSON.stringify({ version: 2, tasks: { ...record(a, 'old'), ...record(b, 'second') } })
  await writeFile(legacy, raw)
  expect(await binding.getSession(b)).toBe('second')
  expect(await restart().getSession(a)).toBe('new')
  expect(await restart().hasConversation('old-old')).toBe(true)
  expect(await readFile(legacy, 'utf8')).toBe(raw)
})

it('recovers from interruption before atomic rename and reads v1 without upgrading the source', async () => {
  const raw = JSON.stringify({ version: 1, tasks: { [a.id]: Object.values(record(a, 'chat'))[0] } })
  await writeFile(legacy, raw)
  await writeFile(destination + '.tmp', '{unfinished')
  expect(await restart().getSession(a)).toBe('chat')
  expect(await readFile(legacy, 'utf8')).toBe(raw)
  await expect(stat(legacy + '.v1.bak')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('serializes competing claims across both files, including when no legacy file exists', async () => {
  const binding = restart()
  const results = await Promise.allSettled([
    binding.bindSession(a, root, 'same'),
    binding.bindSession(b, root, 'same'),
  ])
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  await expect(stat(legacy)).rejects.toMatchObject({ code: 'ENOENT' })
  await binding.bindSession(b, root, 'different')
  expect(await restart().getSession(b)).toBe('different')
  expect(await restart().getSession(a)).toBe('same')
})

it('keeps ambiguous legacy ownership blocked across migration and restart', async () => {
  const short = { ...b, path: join(root, 'b.work.md') }
  const raw = JSON.stringify({
    version: 2,
    tasks: { ...record(a, 'same'), ...record(short, 'same') },
  })
  await writeFile(legacy, raw)
  for (let i = 0; i < 2; i++) {
    await expect(
      restart().prepareRun({ conversationId: 'same', workspacePath: root, runId: 'r' }),
    ).rejects.toThrow('归属冲突')
  }
  expect(await readFile(legacy, 'utf8')).toBe(raw)
})
