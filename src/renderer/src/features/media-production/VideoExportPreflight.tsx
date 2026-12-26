import type {
  MediaAspectRatio,
  MediaProjectPlatform,
  MediaProjectScene,
} from '@shared/media-production/media-project-types'
import { platformShortLabel } from '@shared/media-production/video-versions'

export function VideoExportPreflight({
  open,
  versionLabel,
  platform,
  aspectRatio,
  mutedCopy,
  coverAt,
  scenes,
  warnings,
  reviewTimesCount,
  unassignedCount,
  disabled,
  onJumpCue,
  onMarkCueChecked,
  onClose,
  onConfirm,
}: {
  open: boolean
  versionLabel: string
  platform: MediaProjectPlatform
  aspectRatio: MediaAspectRatio
  mutedCopy: boolean
  coverAt?: number
  scenes: MediaProjectScene[]
  warnings: string
  reviewTimesCount: number
  unassignedCount: number
  disabled: boolean
  onJumpCue: (sceneIndex: number, at: number) => void
  onMarkCueChecked: (sceneIndex: number, cueIndex: number) => void
  onClose: () => void
  onConfirm: () => void
}): React.ReactElement | null {
  if (!open) return null

  const numericCues = scenes.flatMap((scene, sIdx) =>
    (scene.clip?.cues ?? [])
      .map((cue, cIdx) => ({ scene, sIdx, cue, cIdx }))
      .filter(({ cue }) => /\d/.test(cue.text)),
  )
  const uncheckedCount = numericCues.filter(({ cue }) => !cue.checked).length

  const platformLabel = platformShortLabel(platform)
  const subtitle = versionLabel.includes(platformLabel)
    ? `${versionLabel} (${aspectRatio})`
    : `${versionLabel} · ${platformLabel} (${aspectRatio})`

  return (
    <div className="video-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="video-preflight-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导出交付预检"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="vpf-header">
          <div>
            <h3>导出发布包 · 交付预检</h3>
            <small>{subtitle}</small>
          </div>
          <button type="button" onClick={onClose}>
            关闭 ×
          </button>
        </header>

        <div className="vpf-body">
          <section className="vpf-card">
            <div className="vpf-card-head">
              <strong>1. 事实与数字字幕核对</strong>
              <span className={uncheckedCount > 0 || warnings ? 'vpf-warn' : 'vpf-ok'}>
                {uncheckedCount > 0 ? `${uncheckedCount} 项待确认` : warnings ? '有提醒' : '通过 ✓'}
              </span>
            </div>
            {warnings && <p className="vpf-alert">{warnings}</p>}
            {numericCues.length === 0 ? (
              <p className="vpf-muted">当前版本无待核对数字证据字幕。</p>
            ) : (
              <ul className="vpf-list">
                {numericCues.map(({ sIdx, cue, cIdx }) => (
                  <li key={`${sIdx}-${cIdx}`}>
                    <span>
                      {cue.at}s · 「{cue.text}」
                    </span>
                    <div className="vpf-item-actions">
                      <button
                        type="button"
                        onClick={() => {
                          onJumpCue(sIdx, cue.at)
                          onClose()
                        }}
                      >
                        定位帧
                      </button>
                      <button
                        type="button"
                        aria-pressed={cue.checked}
                        onClick={() => onMarkCueChecked(sIdx, cIdx)}
                      >
                        {cue.checked ? '已核对 ✓' : '标记核对'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="vpf-card">
            <div className="vpf-card-head">
              <strong>2. 画面完整性与隐私提醒</strong>
              <span className={unassignedCount > 0 || reviewTimesCount > 0 ? 'vpf-warn' : 'vpf-ok'}>
                {unassignedCount > 0
                  ? `${unassignedCount} 个空画面槽`
                  : reviewTimesCount > 0
                    ? `${reviewTimesCount} 处突变待看`
                    : '就绪 ✓'}
              </span>
            </div>
            <p className="vpf-muted">
              {unassignedCount > 0
                ? '仍有未绑定画面的空槽，请先在视频轨或大纲中补齐画面后再导出。'
                : '请确认对话区、弹窗与输入区无敏感隐私信息；如需打码可在左栏「编辑控制 → 画布取景遮挡」添加。'}
            </p>
          </section>

          <section className="vpf-card">
            <div className="vpf-card-head">
              <strong>3. 本次产出清单</strong>
            </div>
            <ul className="vpf-outputs">
              <li>
                主成片：{platformShortLabel(platform)} ({aspectRatio}) MP4
              </li>
              {mutedCopy && <li>附带无声版：-无声.mp4（便于手机端配平台音乐）</li>}
              <li>
                配套文件：封面 JPG{coverAt !== undefined ? `（${coverAt}s）` : ''} + 字幕 SRT +
                平台配文 Markdown
              </li>
            </ul>
          </section>
        </div>

        <footer className="vpf-footer">
          <button type="button" onClick={onClose}>
            返回微调
          </button>
          <button
            type="button"
            className="primary"
            disabled={disabled || unassignedCount > 0}
            onClick={onConfirm}
          >
            确认导出发布包
          </button>
        </footer>
      </div>
    </div>
  )
}
