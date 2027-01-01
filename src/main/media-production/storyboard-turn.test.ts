import { it, expect, vi } from 'vitest'
import { StoryTurns } from './storyboard-turn'
import type { MediaProject } from '../../shared/media-production/media-project-types'
import { createHash } from 'node:crypto'
const id =
  'video-' +
  createHash('sha256')
    .update(JSON.stringify(['/a', 'v']))
    .digest('hex')
function version(n: number) {
  return {
    id: 'v',
    workspaceRef: { kind: 'local', path: '/a' },
    revision: n,
    scenes: [
      {
        id: 's',
        subtitle: '字幕' + n,
        durationSeconds: n,
        narration: '旁白' + n,
        visualDescription: '画面' + n,
        assetId: 'a' + n,
      },
    ],
  } as MediaProject
}
it('coalesces verified storyboard writes per turn, keeps review across Q&A and replaces an in-flight preview', async () => {
  const start = vi.fn(async (_p: MediaProject, _review: unknown, _signal: AbortSignal) => {})
  const turns = new StoryTurns(start)
  turns.begin(id, 'one')
  turns.saved(version(1), version(2), id)
  turns.saved(version(2), version(3), id)
  expect(start).not.toHaveBeenCalled()
  await turns.finish('one')
  expect(start).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0][1]).toMatchObject({
    changes: [
      {
        sceneId: 's',
        parts: [
          expect.stringContaining('1'),
          expect.stringContaining('字幕1'),
          expect.stringContaining('旁白1'),
          expect.stringContaining('画面1'),
          expect.stringContaining('a1'),
        ],
      },
    ],
  })
})
it('aborts stale output, waits until the next round ends and ignores other projects and no-op turns', async () => {
  const starts: AbortSignal[] = []
  const turns = new StoryTurns(async (_p, _review, signal) => {
    starts.push(signal)
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
  })
  turns.begin(id, 'one')
  turns.saved(version(1), version(2), id)
  void turns.finish('one')
  expect(starts).toHaveLength(1)
  turns.begin(id, 'two')
  turns.saved(version(2), version(3), id)
  expect(starts[0].aborted).toBe(true)
  expect(starts).toHaveLength(1)
  void turns.finish('two')
  expect(starts).toHaveLength(2)
  turns.saved(version(3), version(4))
  expect(starts[1].aborted).toBe(true)
  expect(starts).toHaveLength(3)
  turns.begin(id, 'question')
  await turns.finish('question')
  expect(starts).toHaveLength(3)
  turns.dispose()
})

it('does not render if an empty cue list is made explicit on an unchanged clip', async () => {
  const start = vi.fn(async () => {})
  const turns = new StoryTurns(start)
  const a = version(1)
  const b = version(1)
  a.scenes[0].clip = { start: 0, locked: false, focus: 0.5 }
  b.scenes[0].clip = { start: 0, locked: false, focus: 0.5, cues: [] }
  turns.begin(id, 'unchanged')
  turns.saved(a, b, id)
  await turns.finish('unchanged')
  expect(start).not.toHaveBeenCalled()
})

it('excludes a manual subtitle edit between two Agent saves from the Agent comparison', async () => {
  const start = vi.fn(async (_p: MediaProject, _review: unknown) => {})
  const turns = new StoryTurns(start)
  const before = version(1)
  const a = structuredClone(before)
  a.scenes[0].narration = '新旁白'
  const b = structuredClone(a)
  b.scenes[0].subtitle = '手动输入'
  const c = structuredClone(b)
  c.scenes[0].visualDescription = '新画面'
  turns.begin(id, 'mixed')
  turns.saved(before, a, id)
  turns.saved(a, b)
  turns.saved(b, c, id)
  await turns.finish('mixed')
  expect(start).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0][0]).toBe(c)
  expect(start.mock.calls[0][1]).toMatchObject({
    manual: true,
    changes: [
      {
        sceneId: 's',
        parts: [expect.stringContaining('新旁白'), expect.stringContaining('新画面')],
      },
    ],
  })
})
