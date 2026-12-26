import { useState } from 'react'
import type {
  MediaAspectRatio,
  MediaProject,
  MediaProjectAsset,
  MediaProjectPlatform,
  MediaProjectScene,
} from '@shared/media-production/media-project-types'
import type {
  VideoOutline,
  VideoOutlineChapter,
  VideoReading,
} from '@shared/media-production/video-creation'
import { MediaWorkflowPanels } from './MediaWorkflowPanels'

export function VideoOutlineView({
  project,
  versionLabel,
  platform,
  aspectRatio,
  scenes,
  assets,
  outline,
  readings,
  dirty,
  busy,
  save,
  mutate,
  onChangeOutline,
  onEditChapterText,
  onUpdateScene,
  onAddChapter,
  onRemoveChapter,
  onMoveChapter,
  onPreviewScene,
  onJumpReading,
  onAskAgentOutline,
  onImportAsset,
  onVoiceover,
  hasVoiceover,
  onReplaceScenes,
}: {
  project: MediaProject
  versionLabel: string
  platform: MediaProjectPlatform
  aspectRatio: MediaAspectRatio
  scenes: MediaProjectScene[]
  assets: MediaProjectAsset[]
  outline: VideoOutline
  readings: VideoReading[]
  dirty: boolean
  busy: boolean
  save: () => Promise<boolean>
  mutate: (recipe: (current: MediaProject) => MediaProject) => void
  onChangeOutline: (next: VideoOutline) => void
  onEditChapterText: (chapterId: string, primarySceneId: string | null, text: string) => void
  onUpdateScene: (sceneId: string, patch: Partial<MediaProjectScene>) => void
  onAddChapter: () => void
  onRemoveChapter: (chapterId: string) => void
  onMoveChapter: (index: number, delta: -1 | 1) => void
  onPreviewScene: (sceneIndex: number) => void
  onJumpReading: (atSeconds: number) => void
  onAskAgentOutline: () => void
  onImportAsset: (target?: 'logo' | 'music' | 'narration') => Promise<void>
  onVoiceover: () => Promise<void>
  hasVoiceover: boolean
  onReplaceScenes: (title: string, nextScenes: MediaProjectScene[]) => void
}): React.ReactElement {
  const [showMediaTools, setShowMediaTools] = useState(false)
  const [activeSceneId, setActiveSceneId] = useState<string>(scenes[0]?.id ?? '')
  const chapters = outline.chapters
  const selectedScene = scenes.find((s) => s.id === activeSceneId) ?? scenes[0]

  const patchChapter = (chapterId: string, patch: Partial<VideoOutlineChapter>) => {
    onChangeOutline({
      ...outline,
      source: 'user-authored',
      chapters: chapters.map((ch) => (ch.id === chapterId ? { ...ch, ...patch } : ch)),
    })
  }

  return (
    <div className="video-outline-page">
      <div className="vo-header">
        <div className="vo-title-group">
          <h2>大纲与叙事主线 · {versionLabel}</h2>
          <span className={`vo-source-pill ${outline.source}`}>
            {outline.source === 'user-authored' ? '✓ 手动编辑确认' : '✦ AI 自动梳理'}
          </span>
        </div>
        <div className="vo-header-actions">
          <button type="button" disabled={busy} onClick={onAddChapter}>
            ＋ 新增章节
          </button>
          <button
            type="button"
            disabled={busy || dirty}
            onClick={() => void onVoiceover()}
            title={dirty ? '请先保存修改后再生成配音' : '使用本地 Kokoro 为口播稿生成配音'}
          >
            {hasVoiceover ? '重新本地配音' : '生成本地配音'}
          </button>
          <button type="button" className="primary" onClick={onAskAgentOutline}>
            ✦ 让 Agent 调整大纲
          </button>
        </div>
      </div>

      <label className="vo-goal-box">
        <span>本版本核心目的与受众约束</span>
        <input
          type="text"
          value={outline.goal ?? ''}
          placeholder="例如：向第一次见 Studio 的用户展示 AI 如何根据指令改板与人工核对，剪掉等待，控制在 60 秒内…"
          onChange={(e) =>
            onChangeOutline({
              ...outline,
              source: 'user-authored',
              goal: e.target.value,
            })
          }
        />
      </label>

      <div className="vo-chapters">
        {chapters.map((chapter, idx) => {
          const linked = scenes
            .map((scene, sIdx) => ({ scene, sIdx }))
            .filter(({ scene }) => chapter.sceneIds?.includes(scene.id))
          const primaryLink =
            linked[0] ??
            (chapter.sceneIds === undefined && scenes[idx]
              ? { scene: scenes[idx], sIdx: idx }
              : null)
          const totalDuration =
            Math.round(linked.reduce((sum, item) => sum + item.scene.durationSeconds, 0) * 10) / 10
          const chapterReadings = readings.filter((r) =>
            linked.some(
              ({ scene }) =>
                scene.clip &&
                r.at >= scene.clip.start &&
                r.at < scene.clip.start + scene.durationSeconds,
            ),
          )
          const hasUnassigned = linked.some(({ scene }) => !scene.assetId)

          return (
            <article key={chapter.id} className="vo-chapter-card">
              <div className="vo-chapter-main">
                <div className="vo-chapter-top">
                  <span className="vo-chapter-index">第 {idx + 1} 幕</span>
                  <input
                    className="vo-chapter-title"
                    aria-label={`第 ${idx + 1} 幕标题`}
                    value={chapter.title}
                    onChange={(e) => patchChapter(chapter.id, { title: e.target.value })}
                  />
                  <div className="vo-chapter-ops">
                    <button
                      type="button"
                      aria-label="上移章节"
                      disabled={idx === 0}
                      onClick={() => onMoveChapter(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label="下移章节"
                      disabled={idx === chapters.length - 1}
                      onClick={() => onMoveChapter(idx, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label="删除章节"
                      disabled={chapters.length <= 1}
                      onClick={() => onRemoveChapter(chapter.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>

                <label className="vo-chapter-field">
                  <span>画面要点 / 口播与字幕文案</span>
                  <textarea
                    rows={2}
                    value={
                      primaryLink
                        ? primaryLink.scene.narration ||
                          primaryLink.scene.subtitle ||
                          (chapter.summary ?? '')
                        : (chapter.summary ?? '')
                    }
                    placeholder="写下这一幕想讲的话或画面重点，也可直接让右侧 Agent 帮你润色与重排…"
                    onChange={(e) =>
                      onEditChapterText(chapter.id, primaryLink?.scene.id ?? null, e.target.value)
                    }
                  />
                </label>
              </div>

              <aside className="vo-chapter-side">
                <div className="vo-side-head">关联画面与证据读数</div>
                <div className="vo-side-meta">
                  {linked.length > 0 ? (
                    <>
                      已关联 {linked.length} 段画面 · 共 {totalDuration}s
                    </>
                  ) : (
                    '尚未绑定画面片段'
                  )}
                </div>

                {primaryLink && (
                  <div className="vo-side-asset">
                    <select
                      aria-label={`第 ${idx + 1} 幕素材`}
                      value={primaryLink.scene.assetId ?? ''}
                      onChange={(e) =>
                        onUpdateScene(primaryLink.scene.id, {
                          assetId: e.target.value || null,
                          materialKind: e.target.value ? 'workspace' : 'unassigned',
                        })
                      }
                    >
                      <option value="">待补画面空槽…</option>
                      {assets
                        .filter((a) => a.kind !== 'audio')
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.fileName}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      className="vo-mini-btn"
                      onClick={() => {
                        setActiveSceneId(primaryLink.scene.id)
                        setShowMediaTools(true)
                      }}
                    >
                      {hasUnassigned ? '搜索 / AI 补画面' : '搜索 / AI 替换画面'}
                    </button>
                  </div>
                )}

                {chapterReadings.length > 0 && (
                  <div className="vo-readings">
                    {chapterReadings.map((r, rIdx) => (
                      <button
                        key={`${r.at}-${rIdx}`}
                        type="button"
                        className="vo-reading-chip"
                        title="切到视频态并定位该证据帧"
                        onClick={() => onJumpReading(r.at)}
                      >
                        ● {r.at}s · {r.label} {r.value}
                      </button>
                    ))}
                  </div>
                )}

                {primaryLink && (
                  <button
                    type="button"
                    className="vo-preview-btn"
                    onClick={() => onPreviewScene(primaryLink.sIdx)}
                  >
                    ▶ 切到视频预览此幕
                  </button>
                )}
              </aside>
            </article>
          )
        })}
      </div>

      {showMediaTools && selectedScene && (
        <div className="vo-media-drawer">
          <div className="vo-media-drawer-head">
            <strong>为当前章节补充画面（搜索素材 / AI 生图生视频）</strong>
            <button type="button" onClick={() => setShowMediaTools(false)}>
              收起 ×
            </button>
          </div>
          <MediaWorkflowPanels
            draft={{
              ...project,
              scenes,
              brief: { ...project.brief, platform, aspectRatio },
            }}
            dirty={dirty}
            save={save}
            selectedScene={selectedScene}
            mutate={mutate}
            importSupportingAsset={(target) => onImportAsset(target)}
            replaceScenes={(proposal) => {
              onReplaceScenes(
                proposal.title,
                proposal.scenes.map((s) => ({
                  ...s,
                  clip: { start: 0, focus: 0.5, locked: false },
                })),
              )
            }}
          />
        </div>
      )}
    </div>
  )
}
