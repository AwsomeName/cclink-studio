import { useEffect, useState } from 'react'
import { isAutomaticInstallPhase, type UpdatePhase, type UpdateSnapshot } from '@shared/update'
import type { AppSettings } from '@shared/ipc/settings'
import { APP_VERSION } from '../../app-metadata'
import { useUpdateStore } from '../../stores/update-store'
import { useSettingsStore } from '../../stores/settings-store'
import { SettingsRow, type AppSettingKey } from './SettingsRow'
import { useInlineAction, useRowReset } from './web-search-access'
import './updates-about-settings.css'

const phases = {
  disabled: '未启用更新源',
  idle: '尚未检查',
  checking: '正在检查更新',
  available: '发现新版本',
  downloading: '正在下载',
  verifying: '正在校验下载文件',
  readyToInstall: '已就绪，等待安装',
  checkingInstaller: '正在检查安装程序',
  copyingUpdate: '正在复制更新文件',
  verifyingUpdate: '正在验证更新',
  savingWorkspace: '正在保存工作空间',
  installing: '正在安装',
  failed: '更新失败',
} satisfies Record<UpdatePhase, string>

function describe(snapshot: UpdateSnapshot, confirmed: boolean) {
  if (snapshot.phase === 'idle') {
    if (snapshot.ignoredVersion) return '已忽略 v' + snapshot.ignoredVersion
    if (snapshot.lastCheckedAt) return confirmed ? '已是最新版本' : '已检查，可重新检查'
  }
  return phases[snapshot.phase]
}

const resetArea = () => 'track'
function trackLocked() {
  const { hydrated, installBusy, manualInstallerBusy, snapshot } = useUpdateStore.getState()
  return !hydrated || installBusy || manualInstallerBusy || isAutomaticInstallPhase(snapshot.phase)
}
export function UpdatesSettings({
  settings,
  update: save,
}: {
  settings: AppSettings
  update: (patch: Partial<AppSettings>) => Promise<boolean>
  onReset: (key: AppSettingKey) => void
}) {
  const {
    hydrated,
    hydrate,
    snapshot,
    installBusy,
    manualInstallerBusy,
    openPanel,
    check,
    ignoreVersion,
  } = useUpdateStore()
  const { run, feedback, busy, discardSuccess, failure } = useInlineAction()
  const resetOne = useRowReset('.updates-settings', run, busy, resetArea, trackLocked)
  // A deferred release and a completed no-update check have identical idle snapshots.
  const [confirmed, setConfirmed] = useState<UpdateSnapshot>()
  useEffect(() => {
    if (snapshot.error) discardSuccess()
  }, [snapshot.error, discardSuccess, busy])
  useEffect(() => {
    if (!hydrated) void run('version', () => hydrate(), true)
  }, [run, hydrated, hydrate])
  const { phase, progress, lastCheckedAt, error, availableRelease } = snapshot
  const installing = installBusy || manualInstallerBusy || isAutomaticInstallPhase(phase)
  const pending = ['checking', 'downloading', 'verifying', 'readyToInstall'].includes(phase)
  const mismatch = hydrated && settings.updateTrack !== snapshot.track
  const panel = ['available', 'downloading', 'verifying', 'readyToInstall'].includes(phase)
  const update = (patch: Partial<AppSettings>) =>
    run('track', async () => {
      if (trackLocked()) return
      if (!(await save(patch))) {
        const { error, clearError } = useSettingsStore.getState()
        clearError()
        throw Error(error ?? '更新通道保存失败')
      }
      return '已切换更新通道，请重新检查更新。'
    })
  const command = (operation: typeof check) =>
    run('version', async (current) => {
      setConfirmed(undefined)
      const result = await operation()
      if (
        current() &&
        operation === check &&
        result.ok &&
        result.snapshot.phase === 'idle' &&
        !result.snapshot.error
      )
        setConfirmed(result.snapshot)
      if (!result.ok && !result.snapshot.error) throw Error('操作未完成，请重新检查更新。')
    })
  return (
    <section className="settings-section st-surface updates-settings">
      <h2>更新</h2>
      <section className="st-card">
        <div className="st-actions">
          <strong>当前版本 · v{APP_VERSION}</strong>
          <span role="status">
            {!hydrated
              ? busy
                ? '正在读取更新状态…'
                : '尚未读取更新状态'
              : mismatch && !installing
                ? '请重新检查更新'
                : describe(snapshot, confirmed === snapshot)}
          </span>
        </div>
        {hydrated && !mismatch && (
          <>
            {availableRelease && <p>可用版本 v{availableRelease.version}</p>}
            {progress && (
              <div className="update-progress">
                <progress max={1} value={progress.fraction} />
                {Math.round(progress.fraction * 100)}% ·{' '}
                {Math.round(progress.bytesPerSecond / 1024)} KB/s
              </div>
            )}
            {lastCheckedAt && <p>上次检查 {new Date(lastCheckedAt).toLocaleString()}</p>}
            {error && !failure && (
              <p role="alert">
                {error.userMessage} · {error.code}
              </p>
            )}
          </>
        )}
        <div className="st-actions">
          {!hydrated ? (
            <button disabled={busy} onClick={() => void run('version', () => hydrate())}>
              重试读取
            </button>
          ) : (
            <>
              <button
                className={panel && !mismatch ? '' : 'st-primary'}
                disabled={busy || installing || pending || phase === 'disabled'}
                onClick={() => void command(check)}
              >
                检查更新
              </button>
              {panel && !mismatch && !installing && (
                <button className="st-primary" disabled={busy} onClick={openPanel}>
                  查看更新与安装…
                </button>
              )}
              {phase === 'available' && !mismatch && (
                <button disabled={busy || installing} onClick={() => void command(ignoreVersion)}>
                  忽略此版本
                </button>
              )}
            </>
          )}
        </div>
        {feedback('version')}
      </section>
      <fieldset className="st-card" disabled={busy || installing || !hydrated}>
        <div className="st-card-rows">
          <SettingsRow settingKey="updateTrack" settings={settings} onReset={resetOne}>
            <div className="settings-label">
              <span>更新通道</span>
              <span className="settings-description">
                测试通道接收公开的预发布版和正式版，不包含草稿。 切换后需重新检查更新。
              </span>
            </div>
            <div className="settings-control">
              <select
                aria-label="更新通道"
                className="settings-select"
                value={settings.updateTrack}
                onChange={(event) =>
                  update({ updateTrack: event.target.value as AppSettings['updateTrack'] })
                }
              >
                <option value="stable">稳定版</option>
                <option value="beta">测试版（包含预发布）</option>
              </select>
            </div>
          </SettingsRow>
          {settings.updateTrack === 'beta' && (
            <div className="update-risk">
              <div className="settings-label">
                <span>测试风险</span>
                <span className="settings-description">
                  测试版可能存在未完成能力或兼容问题；可随时切回稳定版。
                </span>
              </div>
            </div>
          )}
        </div>
        {feedback('track') ?? (!busy && mismatch && <p>已切换更新通道，请重新检查更新。</p>)}
      </fieldset>
    </section>
  )
}
