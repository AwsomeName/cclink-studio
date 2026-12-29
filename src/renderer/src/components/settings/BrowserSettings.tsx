import type { AppSettings } from '@shared/ipc/settings'
import { useSettingsStore } from '../../stores/settings-store'
import { SettingsRow, type AppSettingKey } from './SettingsRow'
import { Toggle } from '../common/Toggle'
import { useInlineAction, useRowReset } from './web-search-access'
import { BROWSER_SEARCH_ENGINES } from '@shared/settings-constants'
import { BROWSER_SEARCH_ENGINE_LABELS } from '../../features/browser/browser-address'
import { BrowserAutomationSettings } from './BrowserAutomationSettings'
import { DownloadLocationSettings } from './DownloadLocationSettings'
import './browser-settings.css'
const resetArea = (key: AppSettingKey) =>
  key === 'browserAutomationMode' ? 'automation' : 'browser'
export function BrowserSettings({
  settings,
  update: save,
}: {
  settings: AppSettings
  update: (patch: Partial<AppSettings>) => Promise<boolean>
  onReset: (key: AppSettingKey) => void
}) {
  const action = useInlineAction()
  const resetOne = useRowReset('.browser-settings', action.run, action.busy, resetArea)
  const update = (patch: Partial<AppSettings>) =>
    action.run('browserAutomationMode' in patch ? 'automation' : 'browser', async () => {
      if (!(await save(patch))) {
        const { error, clearError } = useSettingsStore.getState()
        clearError()
        throw Error(error ?? '保存失败')
      }
    })
  return (
    <section className="settings-section st-surface browser-settings">
      <h2>浏览器</h2>
      <fieldset disabled={action.busy} className="st-fields">
        <section className="st-card">
          <h3>浏览与地址栏</h3>
          <div className="st-card-rows">
            <SettingsRow settingKey="defaultZoomMode" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>默认缩放</span>
                <span className="settings-description">新浏览器 Tab 的默认缩放模式。</span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.defaultZoomMode}
                  onChange={(event) =>
                    update({
                      defaultZoomMode: event.target.value as AppSettings['defaultZoomMode'],
                    })
                  }
                >
                  <option value="fit">适应宽度</option>
                  <option value="manual">手动缩放</option>
                </select>
              </div>
            </SettingsRow>

            <SettingsRow
              settingKey="browserAddressBarAutoHide"
              settings={settings}
              onReset={resetOne}
            >
              <div className="settings-label">
                <span>把本页栏并入切页栏</span>
                <span className="settings-description">
                  只对网页生效，适合小屏幕。开启后网址和网页按钮放进标签那一行；左右分栏时仍是两行。
                </span>
              </div>
              <div className="settings-control">
                <Toggle
                  checked={settings.browserAddressBarAutoHide}
                  onChange={(checked) => update({ browserAddressBarAutoHide: checked })}
                />
              </div>
            </SettingsRow>

            <SettingsRow settingKey="browserNightMode" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>网页夜览</span>
                <span className="settings-description">
                  将所有浏览器窗口中的浅色网页调暗，保留网站原有的深色主题。也可在本页栏切换。
                </span>
              </div>
              <div className="settings-control">
                <Toggle
                  checked={settings.browserNightMode}
                  onChange={(checked) => update({ browserNightMode: checked })}
                />
              </div>
            </SettingsRow>
            <SettingsRow settingKey="browserSearchEngine" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>地址栏搜索引擎</span>
                <span className="settings-description">
                  地址栏输入的不是网址时，用它搜索；开头加 ? 可强制搜索。
                </span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.browserSearchEngine}
                  onChange={(event) =>
                    update({
                      browserSearchEngine: event.target.value as AppSettings['browserSearchEngine'],
                    })
                  }
                >
                  {BROWSER_SEARCH_ENGINES.map((engine) => (
                    <option key={engine} value={engine}>
                      {BROWSER_SEARCH_ENGINE_LABELS[engine]}
                    </option>
                  ))}
                </select>
              </div>
            </SettingsRow>

            <SettingsRow settingKey="defaultDeviceMode" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>默认设备模式</span>
                <span className="settings-description">桌面或移动视口。</span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.defaultDeviceMode}
                  onChange={(event) =>
                    update({
                      defaultDeviceMode: event.target.value as AppSettings['defaultDeviceMode'],
                    })
                  }
                >
                  <option value="desktop">桌面</option>
                  <option value="mobile">移动</option>
                </select>
              </div>
            </SettingsRow>
          </div>
          {action.feedback('browser')}
        </section>
        <section className="st-card">
          <h3>Agent 接管网页</h3>
          <div className="st-card-rows">
            <SettingsRow settingKey="browserAutomationMode" settings={settings} onReset={resetOne}>
              <BrowserAutomationSettings update={update} />
            </SettingsRow>
          </div>
          {action.feedback('automation')}
        </section>
        <DownloadLocationSettings action={action} />
      </fieldset>
    </section>
  )
}
