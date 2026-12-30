import { VOICE_BAR_MODES, VOICE_BAR_SIZES } from '@shared/voice-bar'
import { useSettingsStore } from '../../stores/settings-store'
import { useCommandStore } from '../../stores/command-store'

export function VoiceBarSettings() {
  const mode = useSettingsStore((s) => s.settings.voiceBarMode)
  const size = useSettingsStore((s) => s.settings.voiceBarSize)
  return (
    <section className="settings-section voice-settings">
      <h2>浮动语音控制栏</h2>
      <div className="voice-settings-card">
        <div className="voice-settings-row" data-setting-key="voiceBarMode">
          <div className="voice-settings-row-info">
            <strong className="voice-settings-row-title">控制栏状态</strong>
            <div className="voice-settings-row-desc">
              重新打开时恢复上次状态。播报尚未开放，将在后续版本提供。
            </div>
          </div>
          <div className="voice-bar-options" role="group" aria-label="控制栏状态">
            {VOICE_BAR_MODES.map((value) => {
              const label = { off: '关闭', quiet: '静音待命', announce: '自动播报' }[value]
              return (
                <button
                  type="button"
                  aria-label={label}
                  key={value}
                  aria-pressed={mode === value}
                  onClick={() =>
                    void useCommandStore
                      .getState()
                      .executeCommand('voiceBar.setMode', { source: 'toolbar', inputValue: value })
                  }
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
        <div className="voice-settings-row" data-setting-key="voiceBarSize">
          <strong className="voice-settings-row-title">控制栏尺寸</strong>
          <div className="voice-bar-options" role="group" aria-label="控制栏尺寸">
            {VOICE_BAR_SIZES.map((value) => {
              const label = value === 'compact' ? '44px 紧凑' : '52px 宽松'
              return (
                <button
                  type="button"
                  aria-label={label}
                  key={value}
                  aria-pressed={size === value}
                  onClick={() =>
                    void useSettingsStore.getState().updateSettings({ voiceBarSize: value })
                  }
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}
