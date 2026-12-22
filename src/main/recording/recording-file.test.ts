import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { windowIpc } from '../../shared/ipc/window'
import { recordingSpeeds } from '../../shared/recording'
import { openRecordingFile } from './recording-file'

describe('recording file ownership', () => {
  let root: string
  const time = new Date(2026, 11, 17, 8, 2, 3)
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'recording-files-')))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('never overwrites a clip, including a name taken while recording', async () => {
    const file = await openRecordingFile(root, randomUUID(), time)
    const first = join(root, '录屏', '2026-12-17_08-02-03.mp4')
    try {
      await file.handle.writeFile('new')
      await writeFile(first, 'old')
      const result = await file.publish()
      expect(result.name).toBe('2026-12-17_08-02-03-1.mp4')
      expect(await readFile(first, 'utf8')).toBe('old')
      const path = await result.revealPath()
      expect(await readFile(path, 'utf8')).toBe('new')
      const mark = { at: 1.5, kind: 'confirm' as const, value: 'private text' }
      await result.writeMarkers([mark])
      const track = path.slice(0, -4) + '.studio-rec.jsonl'
      expect(await readFile(track, 'utf8')).toBe('{"at":1.5,"kind":"confirm"}\n')
      await expect(result.writeMarkers([])).rejects.toMatchObject({ code: 'EEXIST' })
      await rename(path, path + '.bak')
      await writeFile(path, 'different')
      await expect(result.revealPath()).rejects.toThrow()
    } finally {
      await file.close()
    }
  })

  it('does not follow a recording directory link', async () => {
    const other = join(root, 'other')
    await mkdir(other)
    await symlink(other, join(root, '录屏'), 'junction')
    await expect(openRecordingFile(root, randomUUID(), time)).rejects.toThrow()
    expect(await readdir(other)).toEqual([])
  })

  it('refuses a replaced folder and retains partial bytes at the original location', async () => {
    const file = await openRecordingFile(root, randomUUID(), time)
    const dir = join(root, '录屏')
    try {
      await file.handle.writeFile('partial')
      await rename(dir, dir + '-old')
      await mkdir(dir)
      await expect(file.publish()).rejects.toThrow()
      expect(await readdir(dir)).toEqual([])
      expect(await readdir(dir + '-old')).toHaveLength(1)
    } finally {
      await file.close()
    }
  })

  it('cleans empty output on startup failure', async () => {
    const file = await openRecordingFile(root, randomUUID(), time)
    await expect(file.publish()).rejects.toThrow()
    await file.close()
    expect(await readdir(join(root, '录屏'))).toEqual([])
  })
})

it('limits IPC to approved speeds and never accepts an output path or display source', () => {
  const start = { action: 'start', workspacePath: '/project', speed: 1 }
  for (const speed of recordingSpeeds)
    expect(windowIpc.recording.parseArgs([{ ...start, speed }])[0]).toMatchObject({ speed })
  for (const input of [
    { ...start, speed: 0 },
    { ...start, speed: 25 },
    { ...start, source: 'desktop' },
    { ...start, output: '/tmp/out' },
    { action: 'stop' },
    { action: 'reveal', id: '../../tmp' },
    { action: 'status', path: '/a' },
  ])
    expect(() => windowIpc.recording.parseArgs([input])).toThrow()
})
