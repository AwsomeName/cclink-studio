import type { AppSettings } from '@shared/ipc/settings'
import { useSettingsStore } from '../../stores/settings-store'
import { SettingsRow, type AppSettingKey } from './SettingsRow'
import { Toggle } from '../common/Toggle'
import { useInlineAction, useRowReset } from './web-search-access'
import { useEffect, useState, useCallback, useRef } from 'react'
import type { CadBackendStatus, CadCacheStatus } from '@shared/ipc/cad'
import type { CadBackend } from '@shared/ipc/settings'
import './cad-settings.css'
function cadBackendLabel(value: CadBackend): string {
  switch (value) {
    case 'none':
      return '未启用'
    case 'local-freecad':
      return '本机 FreeCAD'
    case 'managed-freecad':
      return '托管 FreeCAD（未实现）'
    case 'occt-experimental':
      return 'OpenCascade 实验后端'
  }
}

function cadStatusLabel(status: CadBackendStatus | null): string {
  if (!status) return '尚未检测'
  if (status.kind === 'none') return '未启用'
  if (status.available) {
    const version = status.version ? ` · ${status.version}` : ''
    const path = status.path ? ` · ${status.path}` : ''
    return `${cadBackendLabel(status.kind)} 可用${version}${path}`
  }
  return status.error?.message ?? `${cadBackendLabel(status.kind)} 不可用`
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

const resetArea = (key: AppSettingKey) =>
  key === 'cadCacheEnabled' || key === 'cadCacheLimitMb' ? 'cache' : 'backend'
export function CadSettings({
  settings,
  update: save,
}: {
  settings: AppSettings
  update: (patch: Partial<AppSettings>) => Promise<boolean>
  onReset: (key: AppSettingKey) => void
}) {
  const [cadStatus, setCadStatus] = useState<CadBackendStatus | null>(null)
  const [cadCacheStatus, setCadCacheStatus] = useState<CadCacheStatus | null>(null)
  const [path, setPath] = useState(settings.freecadPath)
  const [limit, setLimit] = useState(String(settings.cadCacheLimitMb))
  useEffect(() => setPath(settings.freecadPath), [settings.freecadPath])
  useEffect(() => setLimit(String(settings.cadCacheLimitMb)), [settings.cadCacheLimitMb])
  const { run, busy, feedback, prompt, show, discardSuccess } = useInlineAction<'clear'>()
  const resetOne = useRowReset('.cad-settings', run, busy, resetArea)
  const probe = useRef(0)
  const [checking, setChecking] = useState(false)
  const [readError, setReadError] = useState('')
  useEffect(() => {
    if (readError) discardSuccess()
  }, [busy, readError, discardSuccess])
  const api = () => {
    if (!window.cclinkStudio?.cad) throw Error('CAD 转换功能未加载，请重启 CCLink Studio。')
    return window.cclinkStudio.cad
  }
  const refreshCadStatus = useCallback(async () => {
    const id = ++probe.current
    show(null)
    setChecking(true)
    try {
      const [backend, cache] = await Promise.allSettled([
        api().getBackendStatus(),
        api().getCacheStatus(),
      ])
      if (id !== probe.current) return
      if (backend.status === 'fulfilled') setCadStatus(backend.value)
      if (cache.status === 'fulfilled') setCadCacheStatus(cache.value)
      setReadError(
        [backend, cache]
          .flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []))
          .join('、'),
      )
    } catch (e) {
      if (id === probe.current) setReadError(String(e))
    } finally {
      if (id === probe.current) setChecking(false)
    }
  }, [show])
  useEffect(() => {
    void refreshCadStatus()
    return () => {
      probe.current++
    }
  }, [settings.cadBackend, settings.freecadPath, refreshCadStatus])
  const clearCadCache = () =>
    run('cache', async (current) => {
      const latest = await api().getCacheStatus()
      if (!current()) return
      if (
        !cadCacheStatus ||
        latest.cachePath !== cadCacheStatus.cachePath ||
        latest.entryCount !== cadCacheStatus.entryCount ||
        latest.bytes !== cadCacheStatus.bytes
      ) {
        setCadCacheStatus(latest)
        throw Error('缓存已变更，请重新确认')
      }
      const next = await api().clearCache()
      if (current()) setCadCacheStatus(next)
      return '转换缓存已清理'
    })
  const update = (patch: Partial<AppSettings>) =>
    run(
      'cadCacheLimitMb' in patch || 'cadCacheEnabled' in patch ? 'cache' : 'backend',
      async () => {
        if (
          patch.cadCacheLimitMb !== undefined &&
          (!Number.isInteger(patch.cadCacheLimitMb) ||
            patch.cadCacheLimitMb < 128 ||
            patch.cadCacheLimitMb > 1048576)
        )
          throw Error('请输入 128 到 1048576 之间的整数')
        if (!(await save(patch))) {
          const { error, clearError } = useSettingsStore.getState()
          clearError()
          throw Error(error ?? '保存失败')
        }
      },
    )
  return (
    <section className="settings-section st-surface cad-settings">
      <h2>硬件与 CAD</h2>
      <fieldset disabled={busy} className="st-fields">
        <section className="st-card">
          <h3>三维预览</h3>
          <div className="st-card-rows">
            <SettingsRow settingKey="cadBackend" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>STEP/STP 预览后端</span>
                <span className="settings-description">
                  使用本机已有的 FreeCAD，Studio 不会自动下载。
                </span>
              </div>
              <div className="settings-control">
                <select
                  className="settings-select"
                  value={settings.cadBackend}
                  onChange={(event) =>
                    update({ cadBackend: event.target.value as AppSettings['cadBackend'] })
                  }
                >
                  <option value="none">未启用</option>
                  <option value="local-freecad">本机 FreeCAD</option>
                  <option value="managed-freecad" disabled>
                    托管 FreeCAD（未实现）
                  </option>
                  <option value="occt-experimental">OpenCascade 实验后端</option>
                </select>
              </div>
            </SettingsRow>

            <SettingsRow settingKey="freecadPath" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>FreeCAD 路径</span>
                <span className="settings-description">
                  仅本机 FreeCAD 模式使用。可填写 FreeCADCmd / FreeCAD
                  可执行文件路径；留空时自动查找常见安装位置和 PATH。
                </span>
              </div>
              <div className="settings-control">
                <input
                  className="settings-input"
                  aria-label="FreeCAD 路径"
                  title={path}
                  disabled={settings.cadBackend !== 'local-freecad'}
                  value={path}
                  placeholder="/Applications/FreeCAD.app/Contents/MacOS/FreeCADCmd"
                  onChange={(e) => setPath(e.target.value)}
                  onBlur={() => {
                    if (path !== settings.freecadPath) void update({ freecadPath: path })
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                />
              </div>
            </SettingsRow>

            <div className="cad-status-row">
              <div className="settings-label">
                <span>后端检测</span>
                <span className="settings-description">{cadStatusLabel(cadStatus)}</span>
                {cadStatus?.error?.detail && (
                  <span className="settings-description">{cadStatus.error.detail}</span>
                )}
                {feedback('backend')}
                {readError && !prompt && !feedback('backend') && !feedback('cache') && (
                  <div role="alert">刷新失败，已有数据仅供参考。{readError}</div>
                )}
              </div>
              <div className="settings-control settings-control-inline">
                <button
                  type="button"
                  onClick={() => void refreshCadStatus()}
                  disabled={busy || checking}
                >
                  {checking ? '检测中' : '检测'}
                </button>
              </div>
            </div>
          </div>
        </section>
        <section className="st-card">
          <h3>转换缓存</h3>
          <div className="st-card-rows">
            <SettingsRow settingKey="cadCacheEnabled" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>启用 CAD 转换缓存</span>
                <span className="settings-description">
                  缓存 STEP/STP 转换后的预览网格和尺寸信息。
                </span>
              </div>
              <div className="settings-control">
                <Toggle
                  checked={settings.cadCacheEnabled}
                  onChange={(checked) => update({ cadCacheEnabled: checked })}
                />
              </div>
            </SettingsRow>

            <SettingsRow settingKey="cadCacheLimitMb" settings={settings} onReset={resetOne}>
              <div className="settings-label">
                <span>CAD 缓存上限</span>
                <span className="settings-description">{settings.cadCacheLimitMb} MB</span>
              </div>
              <div className="settings-control">
                <input
                  className="settings-input"
                  type="number"
                  min={128}
                  step={128}
                  aria-label="CAD 缓存上限"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  onBlur={() => {
                    if (limit !== String(settings.cadCacheLimitMb))
                      void update({ cadCacheLimitMb: Number(limit) })
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                />
              </div>
            </SettingsRow>

            <div className="cad-status-row">
              <div className="settings-label">
                <span>转换缓存</span>
                <span className="settings-description">
                  {cadCacheStatus
                    ? `${cadCacheStatus.entryCount} 项 · ${formatBytes(cadCacheStatus.bytes)} · ${cadCacheStatus.cachePath}`
                    : '尚未读取缓存状态'}
                </span>
              </div>
              <div className="settings-control settings-control-inline">
                <button
                  type="button"
                  onClick={() => void refreshCadStatus()}
                  disabled={busy || checking}
                >
                  刷新
                </button>
                <button type="button" onClick={() => show('clear')} disabled={busy || checking}>
                  清理缓存
                </button>
              </div>
            </div>
          </div>

          {prompt && (
            <div className="st-actions" role="group">
              清理转换缓存？下次预览时将重新转换。
              <button onClick={() => show(null)}>取消</button>
              <button className="st-danger-confirm" onClick={() => void clearCadCache()}>
                确认清理
              </button>
            </div>
          )}
          {feedback('cache')}
        </section>
      </fieldset>
    </section>
  )
}
