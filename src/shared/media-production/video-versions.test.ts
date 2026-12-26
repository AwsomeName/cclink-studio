import { describe, expect, it } from 'vitest'
import type { MediaProject } from './media-project-types'
import {
  activateVersionForExport,
  CURRENT_VERSION_ID,
  deleteProjectVersion,
  deriveNewVersion,
  listProjectVersions,
  patchVersionSlice,
  resolveVersionSlice,
} from './video-versions'

function makeProject(): MediaProject {
  return {
    schemaVersion: 1,
    id: '11111111-1111-4111-8111-111111111111',
    workspaceRef: { kind: 'local', path: '/tmp/ws' },
    revision: 1,
    title: '蓝牙戒指演示',
    source: { path: '/tmp/ws/demo.mp4', snapshot: '蓝牙戒指演示' },
    brief: {
      platform: 'bilibili',
      aspectRatio: '16:9',
      targetDurationSeconds: 12,
      brand: { primaryColor: '#3B82F6', callToAction: '' },
    },
    video: {
      kind: 'footage',
      platforms: ['bilibili'],
      mutedCopy: true,
      selectedScene: 0,
      stage: 'edit',
      viewMode: 'video',
      activeVersionId: 'label:v1 · B站横屏',
    },
    versions: [],
    scenes: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        order: 0,
        durationSeconds: 12,
        clip: { start: 0, locked: false, focus: 0.5 },
        narration: '开场演示',
        subtitle: '输入继续，落板 70 个元件',
        visualDescription: '开场演示',
        searchTerms: [],
        generationPrompt: '',
        materialKind: 'unassigned',
        assetId: null,
      },
    ],
    assets: [],
    renderSettings: {
      logoAssetId: null,
      musicAssetId: null,
      musicVolume: 0.18,
      transition: 'cut',
    },
    createdAt: 1000,
    updatedAt: 1000,
  }
}

describe('video-versions', () => {
  it('derives independent platform version tabs and patches them without clobbering head', () => {
    const base = makeProject()
    const { project: withDouyin, version: douyin } = deriveNewVersion(base, {
      fromVersionId: CURRENT_VERSION_ID,
      platform: 'douyin',
      id: 'ver-douyin',
      now: 2000,
    })

    expect(listProjectVersions(withDouyin).map((v) => v.id)).toEqual([
      CURRENT_VERSION_ID,
      'ver-douyin',
    ])
    expect(douyin).toMatchObject({
      id: 'ver-douyin',
      platform: 'douyin',
      aspectRatio: '9:16',
      isCurrent: false,
    })

    const edited = patchVersionSlice(withDouyin, 'ver-douyin', {
      scenes: [
        {
          ...douyin.scenes[0],
          subtitle: '竖屏专属钩子字幕',
          durationSeconds: 8,
        },
      ],
    })

    expect(resolveVersionSlice(edited, CURRENT_VERSION_ID).scenes[0].subtitle).toBe(
      '输入继续，落板 70 个元件',
    )
    expect(resolveVersionSlice(edited, 'ver-douyin').scenes[0].subtitle).toBe('竖屏专属钩子字幕')
    expect(resolveVersionSlice(edited, 'ver-douyin').durationSeconds).toBe(8)

    const forExport = activateVersionForExport(edited, 'ver-douyin')
    expect(forExport.brief.platform).toBe('douyin')
    expect(forExport.brief.aspectRatio).toBe('9:16')
    expect(forExport.scenes[0].subtitle).toBe('竖屏专属钩子字幕')
  })

  it('deletes non-current or current versions safely while keeping at least one version', () => {
    const base = makeProject()
    expect(deleteProjectVersion(base, CURRENT_VERSION_ID)).toBeNull()

    const { project: twoVersions } = deriveNewVersion(base, {
      fromVersionId: CURRENT_VERSION_ID,
      platform: 'wechat-video',
      label: 'v2 · 视频号竖屏',
      id: 'ver-wx',
    })

    const deletedNonHead = deleteProjectVersion(twoVersions, 'ver-wx')
    expect(deletedNonHead).not.toBeNull()
    expect(listProjectVersions(deletedNonHead!.project)).toHaveLength(1)

    const deletedHead = deleteProjectVersion(twoVersions, CURRENT_VERSION_ID)
    expect(deletedHead).not.toBeNull()
    expect(deletedHead!.promotedVersionId).toBe('ver-wx')
    expect(listProjectVersions(deletedHead!.project)).toHaveLength(1)
    expect(deletedHead!.project.brief.platform).toBe('wechat-video')
    expect(deletedHead!.project.brief.aspectRatio).toBe('9:16')
  })

  it('generates distinct labels when deriving multiple versions on the same platform', () => {
    const base = makeProject()
    const first = deriveNewVersion(base, {
      fromVersionId: CURRENT_VERSION_ID,
      platform: 'douyin',
      id: 'ver-1',
    })
    const second = deriveNewVersion(first.project, {
      fromVersionId: CURRENT_VERSION_ID,
      platform: 'douyin',
      id: 'ver-2',
    })
    expect(first.version.label).not.toBe(second.version.label)
  })
})
