import { describe, expect, it } from 'vitest'
import type { MediaProject } from '@shared/media-production/media-project-types'
import type { MediaRenderTask } from '@shared/media-production/media-render-types'
import { aiVideoSteps, sceneChanges, type AiVideoState } from './AiVideo'

const scene = (id: string, durationSeconds: number, subtitle: string) => ({
  id,
  order: 0,
  durationSeconds,
  narration: '',
  subtitle,
  visualDescription: '',
  searchTerms: [],
  generationPrompt: '',
  materialKind: 'workspace' as const,
  assetId: 'a',
})
const project = (revision: number, scenes: ReturnType<typeof scene>[]) =>
  ({ id: 'p', revision, title: '样机', scenes }) as unknown as MediaProject
const render = (revision: number, status: MediaRenderTask['status']): MediaRenderTask => ({
  id: `r${revision}`,
  workspacePath: '/w',
  projectId: 'p',
  projectRevision: revision,
  status,
  step: status === 'succeeded' ? 'completed' : 'rendering-scenes',
  progress: status === 'succeeded' ? 100 : 62,
  outputPath: '/w/视频/样机/成片/样机.mp4',
  createdAt: 0,
  updatedAt: 41_000,
})
const before = project(3, [scene('s1', 5, '开场'), scene('s2', 6, '一次充电，连续使用四十个小时')])
const after = project(4, [scene('s1', 5, '开场'), scene('s2', 4, '一次充电，用 40 小时')])
const state = (patch: Partial<AiVideoState>): AiVideoState => ({
  project: after,
  directory: '/w/视频/样机',
  before,
  renders: [],
  runtime: { available: true, version: '7.1', source: 'system-path' },
  error: null,
  ...patch,
})
const marks = (steps: ReturnType<typeof aiVideoSteps>) =>
  Object.fromEntries(steps.map((step) => [step.key, step.state]))

describe('AI video steps', () => {
  it('does not infer a commit from acceptance alone', () => {
    expect(marks(aiVideoSteps('done', state({}), null)).commit).toBe('pending')
    expect(
      marks(aiVideoSteps('done', state({}), null, { state: 'committed', commit: 'a'.repeat(40) }))
        .commit,
    ).toBe('done')
    expect(
      marks(aiVideoSteps('done', state({}), null, { state: 'not-repository', message: '非仓库' }))
        .commit,
    ).toBe('pending')
  })
  it('lists per-scene changes against 改前', () => {
    expect(sceneChanges(before, after)).toEqual([
      {
        sceneId: 's2',
        index: 1,
        title: '一次充电，用 40 小时',
        parts: ['时长 6 → 4 秒', '字幕「一次充电，连续使用四十个小时」→「一次充电，用 40 小时」'],
      },
    ])
  })

  it('follows the real render of the current revision', () => {
    expect(marks(aiVideoSteps('running', state({ project: before }), null))).toMatchObject({
      edit: 'active',
      render: 'pending',
    })
    const rendering = aiVideoSteps('waiting', state({ renders: [render(4, 'running')] }), null)
    expect(marks(rendering)).toMatchObject({ edit: 'done', render: 'active', confirm: 'active' })
    expect(rendering[1].evidence).toContain('62%')
    // A finished render of an older revision does not count for the new storyboard.
    expect(
      marks(aiVideoSteps('waiting', state({ renders: [render(3, 'succeeded')] }), null)).render,
    ).toBe('pending')
    expect(
      marks(aiVideoSteps('waiting', state({ renders: [render(4, 'succeeded')] }), null)).render,
    ).toBe('done')
  })

  it('says why it cannot render without FFmpeg', () => {
    const steps = aiVideoSteps(
      'waiting',
      state({
        runtime: {
          available: false,
          version: null,
          source: 'unavailable',
          reason: '未找到 ffmpeg',
        },
      }),
      null,
    )
    expect(marks(steps).render).toBe('failed')
    expect(steps[1].evidence).toContain('没有 FFmpeg')
    expect(steps[2].evidence).toContain('只提交分镜')
  })
})
