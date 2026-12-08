import { useEffect, useState } from 'react'
import type { DownloadLocationStatus } from '@shared/ipc/settings'
import { DOWNLOAD_LOCATION_MODES, type DownloadLocationMode } from '@shared/settings-constants'
import { useSettingsStore } from '../../stores/settings-store'
import './download-location-settings.css'

const labels = { system: '系统下载文件夹', custom: '自定义文件夹', ask: '每次下载前询问' }
interface Options {
  mode: DownloadLocationMode
  status?: DownloadLocationStatus
  busy: boolean
  error: string
  select: (mode: DownloadLocationMode) => void
  choose: () => void
  reveal: () => void
}

export function DownloadLocationControls({
  mode,
  status,
  busy,
  error,
  select,
  choose,
  reveal,
}: Options): React.ReactElement {
  const issue = status?.issue
  const descriptions = {
    system: '自动保存到' + (status?.systemDownloadsLabel || '系统下载目录') + '，重名自动编号。',
    custom: '保存到选定的本机或外接磁盘文件夹。',
    ask: '每次选择保存位置和文件名。',
  }
  return (
    <section className="settings-section download-location">
      <h2>
        下载{' '}
        {status && (
          <small className={'download-location-health' + (issue ? ' degraded' : '')}>
            {issue ? '目录不可用' : mode === 'custom' ? '已验证可写' : '已就绪'}
          </small>
        )}
      </h2>
      <div className="settings-group">
        <div className="settings-row download-location-row">
          <fieldset disabled={busy}>
            <legend>下载保存位置</legend>
            <div className="download-location-modes">
              {DOWNLOAD_LOCATION_MODES.map((value) => (
                <label key={value} className={mode === value ? 'selected' : ''}>
                  <span>
                    <input
                      type="radio"
                      name="download-location"
                      checked={mode === value}
                      onChange={() => select(value)}
                    />
                    {labels[value]}
                  </span>
                  <small>{descriptions[value]}</small>
                </label>
              ))}
            </div>
          </fieldset>
          <div className={'download-location-detail' + (issue ? ' degraded' : '')}>
            <strong>{mode === 'ask' ? '对话框初始位置' : '当前保存文件夹'}</strong>
            <span>
              {mode === 'ask'
                ? status?.dialogDirectoryLabel
                : mode === 'custom'
                  ? status?.customDirectoryLabel
                  : status?.systemDownloadsLabel}
            </span>
            {issue && (
              <div role="alert">
                {issue.message}。
                {!status?.willTrySystemFallback
                  ? '请更改文件夹后重试。'
                  : '本次下载将尝试保存至系统下载文件夹，原路径会保留。'}
              </div>
            )}
            <div className="download-location-actions">
              {(mode !== 'ask' || error) && (
                <button disabled={busy} onClick={choose}>
                  {mode !== 'custom'
                    ? '选择自定义文件夹…'
                    : issue
                      ? '重新选择文件夹…'
                      : '更改文件夹…'}
                </button>
              )}
              {mode !== 'ask' && (
                <button disabled={busy || !status || !!issue} onClick={reveal}>
                  在 Finder 中打开
                </button>
              )}
              {mode !== 'system' && (
                <button disabled={busy} onClick={() => select('system')}>
                  恢复默认
                </button>
              )}
            </div>
          </div>
          {error && (
            <div role="alert" className="settings-error">
              {error}
            </div>
          )}
          <small className="settings-description">
            适用于浏览器手动下载、网页图片和消息图片卡片。Agent 任务下载保存在任务临时区。
          </small>
        </div>
      </div>
    </section>
  )
}

export function DownloadLocationSettings(): React.ReactElement {
  const { downloadLocationMode: mode, customDownloadDirectory } = useSettingsStore(
    (state) => state.settings,
  )
  const [status, setStatus] = useState<DownloadLocationStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const current = ++generation
      void window.cclinkStudio.settings
        .getDownloadLocationStatus()
        .then((result) => {
          if (current === generation) setStatus(result)
        })
        .catch((cause: unknown) => {
          if (current === generation) setError(String(cause))
        })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [mode, customDownloadDirectory, revision])
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
      setRevision((n) => n + 1)
    }
  }
  const choose = () =>
    void run(async () => {
      const result = await window.cclinkStudio.settings.chooseDownloadDirectory()
      if (!result.success) throw new Error(result.error)
      if (result.settings) useSettingsStore.setState({ settings: result.settings })
    })
  const select = (next: DownloadLocationMode) => {
    if (next === 'custom' && !customDownloadDirectory) return choose()
    void run(async () => {
      const store = useSettingsStore.getState()
      if (!(await store.updateSettings({ downloadLocationMode: next }))) {
        const reason = useSettingsStore.getState().error ?? '设置更新失败'
        // This row displays the failure and its recovery action together.
        store.clearError()
        throw new Error(
          next === 'custom'
            ? `无法使用记住的文件夹「${customDownloadDirectory}」：${reason}`
            : reason,
        )
      }
    })
  }
  return (
    <DownloadLocationControls
      mode={mode}
      status={status?.mode === mode ? status : undefined}
      busy={busy}
      error={error}
      select={select}
      choose={choose}
      reveal={() => void run(() => window.cclinkStudio.settings.revealDownloadDirectory())}
    />
  )
}
