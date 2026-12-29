import { useEffect, useState, useRef } from 'react'
import type { DownloadLocationStatus } from '@shared/ipc/settings'
import { DOWNLOAD_LOCATION_MODES, type DownloadLocationMode } from '@shared/settings-constants'
import { useSettingsStore } from '../../stores/settings-store'
import { revealInline, type useInlineAction } from './web-search-access'
import './download-location-settings.css'

const labels = { system: '系统下载文件夹', custom: '自定义文件夹', ask: '每次下载前询问' }
interface Options {
  mode: DownloadLocationMode
  status?: DownloadLocationStatus
  busy: boolean
  stale?: boolean
  error: string
  select: (mode: DownloadLocationMode) => void
  choose: () => void
  reveal: () => void
}

export function DownloadLocationControls({
  mode,
  status,
  stale,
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
    <section className="st-card download-location">
      <h3>
        下载与图片保存位置{' '}
        {status && (
          <small className={'download-location-health' + (issue ? ' degraded' : '')}>
            {stale
              ? '上次读取，待刷新'
              : issue
                ? '目录不可用'
                : mode === 'custom'
                  ? '已验证可写'
                  : '已就绪'}
          </small>
        )}
      </h3>
      <div className="st-card-rows">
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
            {issue && !error && (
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
                <button disabled={busy || stale || !status || !!issue} onClick={reveal}>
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
            <div role="alert" className="st-feedback" key={error} ref={revealInline}>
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

export function DownloadLocationSettings({
  action,
}: {
  action: ReturnType<typeof useInlineAction<never>>
}): React.ReactElement {
  const { downloadLocationMode: mode, customDownloadDirectory } = useSettingsStore(
    (state) => state.settings,
  )
  const [status, setStatus] = useState<{ data: DownloadLocationStatus; directory: string }>()
  const [failure, setFailure] = useState('')
  const [readError, setReadError] = useState('')
  const [revision, setRevision] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    async function refresh() {
      const id = ++generation.current
      try {
        const result = await window.cclinkStudio.settings.getDownloadLocationStatus()
        if (id === generation.current) {
          setStatus({ data: result, directory: customDownloadDirectory })
          setReadError('')
        }
      } catch (e) {
        if (id === generation.current) {
          setReadError(String(e))
        }
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation.current++
      window.removeEventListener('focus', refresh)
    }
  }, [mode, customDownloadDirectory, revision])
  const { discardSuccess } = action
  useEffect(() => {
    if (readError) discardSuccess()
  }, [readError, discardSuccess, action.busy])
  const run = (operation: (current: () => boolean) => Promise<unknown>) =>
    action.run('downloads', async (current) => {
      generation.current++
      try {
        await operation(current)
      } catch (e) {
        if (current()) setFailure(e instanceof Error ? e.message : String(e))
        throw e
      } finally {
        if (current()) setRevision((n) => n + 1)
      }
    })
  const choose = () =>
    void run(async () => {
      const before = useSettingsStore.getState().settings
      const result = await window.cclinkStudio.settings.chooseDownloadDirectory()
      if (!result.success) throw new Error(result.error)
      if (!result.settings) return
      const { downloadLocationMode, customDownloadDirectory } = result.settings
      // The picker persists these two fields. Never replace unrelated live settings.
      const latest = useSettingsStore.getState().settings
      if (
        latest.downloadLocationMode !== before.downloadLocationMode ||
        latest.customDownloadDirectory !== before.customDownloadDirectory
      ) {
        if (
          latest.downloadLocationMode !== downloadLocationMode ||
          latest.customDownloadDirectory !== customDownloadDirectory
        )
          await useSettingsStore.getState().loadSettings()
        return
      }
      useSettingsStore.setState({
        settings: { ...latest, downloadLocationMode, customDownloadDirectory },
      })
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
    <>
      <DownloadLocationControls
        mode={mode}
        stale={!!readError}
        status={
          status?.data.mode === mode && status.directory === customDownloadDirectory
            ? status.data
            : undefined
        }
        busy={action.busy}
        error={
          action.feedback('downloads')
            ? failure
            : action.feedback('automation') || action.feedback('browser')
              ? ''
              : readError
        }
        select={select}
        choose={choose}
        reveal={() => void run(() => window.cclinkStudio.settings.revealDownloadDirectory())}
      />
      {readError && (
        <button
          className="st-button"
          onClick={() => {
            action.show(null)
            setRevision((n) => n + 1)
          }}
        >
          重试读取下载位置
        </button>
      )}
    </>
  )
}
