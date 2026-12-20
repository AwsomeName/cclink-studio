import { useEffect, useState } from 'react'
import { BROWSER_AUTOMATION_MODES, type BrowserAutomationMode } from '@shared/settings-constants'
import { useSettingsStore } from '../../stores/settings-store'
import './browser-automation-settings.css'

const labels = { 'on-demand': '按需接管', 'legacy-cdp': '旧版 CDP' }

export function BrowserAutomationSettings(): React.ReactElement {
  const selected = useSettingsStore((state) => state.settings.browserAutomationMode)
  const update = useSettingsStore((state) => state.updateSettings)
  const loading = useSettingsStore((state) => state.loading)
  const [current, setCurrent] = useState<BrowserAutomationMode | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void window.cclinkStudio.settings
      .getActiveBrowserAutomationMode()
      .then(setCurrent, () => setFailed(true))
  }, [])

  const select = async (mode: BrowserAutomationMode) => {
    if (saving || selected === mode) return
    setSaving(true)
    try {
      await update({ browserAutomationMode: mode })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="browser-automation-settings">
      <div className="browser-automation-choice">
        <div className="settings-label">
          <span data-active-mode={current ?? undefined}>
            {current
              ? '当前使用' + labels[current]
              : failed
                ? '读取当前接管方式失败'
                : '正在读取接管方式…'}
          </span>
          <span className="settings-description">
            按需接管只连接任务授权的网页。旧版会在启动时打开本机调试端口，建议仅在遇到兼容问题时使用。
          </span>
        </div>
        <div role="group" aria-label="下次启动时使用">
          {BROWSER_AUTOMATION_MODES.map((mode) => (
            <button
              type="button"
              key={mode}
              className="settings-secondary-btn"
              data-automation-mode={mode}
              aria-pressed={selected === mode}
              disabled={loading || saving || !current}
              onClick={() => void select(mode)}
            >
              {labels[mode]}
            </button>
          ))}
        </div>
      </div>
      {(current === 'legacy-cdp' || selected === 'legacy-cdp') && (
        <p className="settings-description">旧版运行期间，本机其他程序可能通过调试端口访问网页。</p>
      )}
      {current && !loading && current !== selected && (
        <div className="browser-automation-change" role="status">
          <div className="settings-label">
            <span>下次启动将使用{labels[selected]}</span>
            <span className="settings-description">
              本次运行保持不变。请先保存网页内容，结束任务后再退出并重新打开 Studio。
            </span>
          </div>
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={saving}
            onClick={() => void select(current)}
          >
            撤销
          </button>
        </div>
      )}
    </div>
  )
}
