import { isAutomaticInstallPhase, isUpdateFinalizing } from '@shared/update'
import { useEffect } from 'react'
import { IconClose, IconCloud, IconRefresh } from '../common/Icons'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
import { endableTerminalIds, useUpdateStore } from '../../stores/update-store'
import { viewTerminalSession } from '../../features/terminal/view-terminal-session'
import { useToastStore } from '../common/Toast'
import { canStopTasks } from '../../features/update/update-tasks'
import { useTabStore } from '../../stores/tab-store'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { UpdateTaskList } from './UpdateTaskList'
import { ManualUpdateGuide } from './ManualUpdateGuide'
import { UpdatePackageFailure, failureActions } from './UpdatePackageFailure'
import './update-panel-terminals.css'
import './update-manual.css'

export function UpdatePanel(): React.ReactElement | null {
  const snapshot = useUpdateStore((state) => state.snapshot)
  const open = useUpdateStore((state) => state.panelOpen)
  const close = useUpdateStore((state) => state.closePanel)
  const check = useUpdateStore((state) => state.check)
  const startDownload = useUpdateStore((state) => state.startDownload)
  const startDownloadInBackground = useUpdateStore((state) => state.startDownloadInBackground)
  const cancelDownload = useUpdateStore((state) => state.cancelDownload)
  const defer = useUpdateStore((state) => state.defer)
  const ignoreVersion = useUpdateStore((state) => state.ignoreVersion)
  const openManualInstaller = useUpdateStore((state) => state.openManualInstaller)
  const manualAction = useUpdateStore((state) => state.manualAction)
  const manualInstallerBusy =
    useUpdateStore((state) => state.manualInstallerBusy) || !!snapshot.manualVerifying
  const manualInstallerError = useUpdateStore((state) => state.manualInstallerError)
  const shown = useUpdateStore((state) => state.installPreparation)
  const preparation = shown?.snapshot.operationId === snapshot.operationId ? shown : null
  const installBusy = useUpdateStore((state) => state.installBusy)
  const installAndRestart = useUpdateStore((state) => state.installAndRestart)
  const endTerminalsAndInstall = useUpdateStore((state) => state.endTerminalsAndInstall)
  const stopTasksAndInstall = useUpdateStore((state) => state.stopTasksAndInstall)
  const tasks = snapshot.phase === 'readyToInstall' ? preparation?.tasks : undefined
  const retry =
    !installBusy &&
    tasks?.some((t) => t.state === '未确认停止' || t.state === '已停止' || t.state === '已结束')
  const dirty =
    tasks &&
    preparation?.impacts.some((i) => i.kind === 'editor') &&
    useTabStore.getState().tabs.find((tab) => tab.dirty)
  const installing = isUpdateFinalizing(snapshot.phase)
  const endableCount = endableTerminalIds(preparation).length

  useEffect(() => {
    if (!installing) return
    const freeze = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', freeze, true)
    return () => window.removeEventListener('keydown', freeze, true)
  }, [installing])

  useFloatingSurfaceRegistration(open || installing)
  useEscapeDismiss(open && !installing && !installBusy && !manualInstallerBusy, close)

  // Block pointer input only during the final save and handoff. Keep the status bar visible.
  if (installing) return <div className="update-input-guard" aria-hidden="true" />
  if (!open || isAutomaticInstallPhase(snapshot.phase)) return null

  const release = snapshot.availableRelease ?? snapshot.error?.failedRelease
  const manual = !snapshot.canInstallAutomatically
  const unofficial = snapshot.installationTrust === 'unofficial'
  const guide = snapshot.manualGuide
  const ready = snapshot.phase === 'readyToInstall'
  const verifying = ready && manualInstallerBusy && !guide
  const refreshing = snapshot.readyCheck === 'checking'
  const failure = verifying ? undefined : snapshot.error?.packageFailure
  const newer =
    ready && !preparation && !guide && !verifying && !failure && !refreshing
      ? snapshot.newerRelease
      : null
  const normalReady = ready && !guide && !failure && !newer
  const retryPackage = async () => {
    if (failure === 'incomplete' || failure === 'open') return openManualInstaller()
    if (failure !== 'corrupt') return check()
    if (snapshot.availableRelease) return startDownload()
    const result = await check()
    if (result.ok && result.snapshot.availableRelease?.version === release?.version)
      return startDownload()
  }
  const busy =
    snapshot.phase === 'checking' ||
    snapshot.phase === 'downloading' ||
    snapshot.phase === 'verifying'

  return (
    <div className="update-panel-overlay" onMouseDown={close}>
      <section
        className={tasks ? 'update-panel update-panel-with-tasks' : 'update-panel'}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-panel-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="update-panel-header">
          <div>
            <h2 id="update-panel-title">CCLink Studio 更新</h2>
            <p>
              {tasks && release ? (
                `v${snapshot.currentVersion}　→　v${release.version}　·　安装包已校验`
              ) : (
                <>
                  当前版本 v{snapshot.currentVersion}
                  {unofficial && failure !== 'differentPublisher'
                    ? '（非官方签名版本）'
                    : ''} · {snapshot.track === 'beta' ? '测试通道' : '稳定通道'}
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            title="关闭"
            disabled={installBusy || manualInstallerBusy}
            onClick={close}
          >
            <IconClose size={16} />
          </button>
        </header>

        <div className="update-panel-body">
          {snapshot.phase === 'disabled' && (
            <UpdateMessage
              title="当前构建未启用更新服务"
              detail="本机功能不受影响；正式 macOS 安装包会使用公开更新源。"
            />
          )}

          {snapshot.phase === 'idle' && (
            <UpdateMessage
              title={snapshot.lastCheckedAt ? '已是最新版本' : '尚未检查更新'}
              detail={
                snapshot.lastCheckedAt
                  ? `上次检查：${formatDateTime(snapshot.lastCheckedAt)}`
                  : snapshot.track === 'beta'
                    ? '点击下方按钮检查公开测试版和正式版。'
                    : '点击下方按钮检查公开正式版。'
              }
            />
          )}

          {snapshot.phase === 'checking' && (
            <UpdateMessage title="正在检查更新" detail="正在读取公开 Release 和更新清单…" />
          )}

          {guide && <ManualUpdateGuide snapshot={snapshot} />}
          {release && !tasks && !guide && (
            <div className="update-release">
              <div className="update-release-title">
                <IconCloud size={18} />
                <div>
                  <strong>
                    {failure
                      ? ''
                      : snapshot.phase === 'downloading'
                        ? '正在下载 '
                        : ready && manual
                          ? '已下载 '
                          : '发现 '}
                    v{release.version}
                    {release.prerelease ? ' · 测试版' : ' · 正式版'}
                  </strong>
                  <span>
                    {release.architecture} · {formatBytes(release.asset.size)} ·{' '}
                    {formatDateTime(release.publishedAt)}
                  </span>
                  {snapshot.lastCheckedAt && (
                    <span>上次成功检查：{formatDateTime(snapshot.lastCheckedAt)}</span>
                  )}
                </div>
              </div>
              {release.releaseNotes && !failure && !verifying && !newer && (
                <pre className="update-release-notes">{release.releaseNotes}</pre>
              )}
            </div>
          )}

          {snapshot.phase === 'available' && manual && (
            <div className="update-message update-notice" role="note">
              <strong>{unofficial ? '本次更新需要手工替换安装' : '本次请手工替换安装'}</strong>
              <span>
                {unofficial ? '当前 Studio 不是官方签名版本，' : '暂时无法确认当前安装，本次'}
                无法自动重启替换。你可以先下载新版本，下载并通过安全检查后，打开安装包将「CCLink
                Studio 开源版」拖入“应用程序”
                {unofficial ? '替换一次，之后即可恢复自动更新。' : '完成一次替换。'}
              </span>
            </div>
          )}
          {snapshot.phase === 'available' && snapshot.error && release && (
            <div className="update-error update-refresh-error" role="status">
              <strong>未能刷新最新版本</strong>
              <span>
                {snapshot.error.userMessage}。已保留 v{release.version}
                ，仍可下载或重试检查。
              </span>
            </div>
          )}

          {snapshot.phase === 'downloading' && snapshot.progress && (
            <div className="update-download-progress">
              <div className="update-progress-label">
                <span>正在下载</span>
                <span>{Math.round(snapshot.progress.fraction * 100)}%</span>
              </div>
              <progress
                value={snapshot.progress.downloadedBytes}
                max={snapshot.progress.totalBytes}
              />
              <div className="update-progress-detail">
                <span>
                  {formatBytes(snapshot.progress.downloadedBytes)} /{' '}
                  {formatBytes(snapshot.progress.totalBytes)}
                </span>
                <span>{formatBytes(snapshot.progress.bytesPerSecond)}/秒</span>
              </div>
            </div>
          )}

          {snapshot.phase === 'downloading' && manual && (
            <span className="update-inline-hint">
              {unofficial
                ? '下载完成后需要打开安装包手工替换一次，当前不会自动退出。'
                : '暂时无法确认当前安装，下载完成后请打开安装包手工替换，当前不会自动退出。'}
            </span>
          )}
          {snapshot.phase === 'verifying' && (
            <UpdateMessage title="正在校验下载文件" detail="正在核对文件大小和完整性…" />
          )}

          {verifying && (
            <div className="update-verifying-row" role="status">
              <span className="update-spinner" aria-hidden="true" />
              <UpdateMessage
                title="正在进行安全检查"
                detail={`正在核对 v${release?.version} 安装包的文件完整性、官方发布者身份、Apple 安全检查与版本信息，请稍候…`}
              />
            </div>
          )}
          {newer && release && (
            <>
              <div className="update-message update-notice" role="status">
                <strong>
                  发现更新版本 v{newer.version} · {newer.prerelease ? '测试版' : '正式版'}
                </strong>
                <span>
                  {newer.architecture} · {formatBytes(newer.asset.size)} ·{' '}
                  {formatDateTime(newer.publishedAt)}
                </span>
                <span>
                  下载新版期间会保留已下载的 v{release.version}。如果中途取消下载，你仍可直接
                  {manual ? '打开' : '安装'} v{release.version} 安装包。
                </span>
              </div>
              {newer.releaseNotes && (
                <pre className="update-release-notes">{newer.releaseNotes}</pre>
              )}
            </>
          )}
          {normalReady &&
            !tasks &&
            !verifying &&
            (manual ? (
              <UpdateMessage
                title="更新已下载，请打开安装包手工替换"
                detail={
                  (unofficial
                    ? '当前 Studio 不是官方签名版本，无法自动重启替换。'
                    : '暂时无法确认当前安装，本次请手工替换。') +
                  '点击“打开安装包”会先核对文件完整性、官方发布者与 Apple 安全检查。通过后会在访达中打开，将「CCLink Studio 开源版」拖入“应用程序”' +
                  (unofficial ? '替换一次即可。' : '完成替换。')
                }
              />
            ) : (
              <UpdateMessage
                title="更新已下载并通过校验"
                detail="点击“安装并重启”后可以继续工作。准备完成后 Studio 会保存工作现场并自动重启，空闲终端会一并关闭。"
              />
            ))}
          {normalReady && !verifying && snapshot.readyCheck === 'latest' && (
            <div className="update-message update-notice" role="status">
              <strong>当前已下载的就是最新版本</strong>
            </div>
          )}
          {failure && release && <UpdatePackageFailure kind={failure} version={release.version} />}
          {preparation && snapshot.phase === 'readyToInstall' && (
            <div role="status">
              {tasks ? (
                <UpdateTaskList
                  tasks={tasks}
                  busy={installBusy}
                  close={close}
                  otherWork={preparation.impacts.some((i) => !i.run)}
                />
              ) : (
                <>
                  <strong>
                    {preparation.ok ? '请确认以下安装影响' : '请先处理以下事项，再重试安装'}
                  </strong>
                  <p>
                    {preparation.ok
                      ? '将保存工作台状态并正常退出。若新版启动失败，会恢复旧版。'
                      : '当前版本不会退出。'}
                  </p>
                </>
              )}
              {preparation.impacts.map((impact, index) => {
                if (tasks && impact.run) return null
                const terminal = impact.terminal
                if (!terminal)
                  return (
                    <p key={index}>
                      {impact.label}：{impact.detail}
                    </p>
                  )
                return (
                  <div key={terminal.sessionId} className="update-terminal">
                    <div>
                      <strong>{impact.label}</strong>
                      <span>{impact.detail}</span>
                    </div>
                    <button
                      type="button"
                      disabled={installBusy || manualInstallerBusy}
                      onClick={() => void viewTerminal(terminal.sessionId, close)}
                    >
                      查看
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {ready && snapshot.readyCheck === 'failed' && (
            <div className="update-error" role="status">
              <strong>未能刷新最新版本</strong>
              <span>
                {snapshot.error?.userMessage}。已保留 v{release?.version}，仍可安装或重试检查。
              </span>
            </div>
          )}
          {!failure &&
            snapshot.readyCheck !== 'failed' &&
            (manualInstallerError || (ready && snapshot.error)) && (
              <div className="update-error" role="alert">
                <strong>{manualInstallerError ?? snapshot.error?.userMessage}</strong>
                <span>
                  {snapshot.error?.retryable === false
                    ? '当前版本不会被替换。'
                    : '当前版本不会被替换；可以直接重试。'}
                </span>
              </div>
            )}

          {!failure && snapshot.phase === 'failed' && snapshot.error && (
            <div className="update-error" role="alert">
              <strong>{snapshot.error.userMessage}</strong>
            </div>
          )}
        </div>

        <footer className="update-panel-actions">
          {snapshot.phase === 'available' && (
            <>
              <button type="button" onClick={() => void check()}>
                <IconRefresh size={14} />
                重新检查
              </button>
              <button type="button" onClick={() => void ignoreVersion()}>
                忽略此版本
              </button>
              <button type="button" onClick={() => void defer()}>
                稍后提醒
              </button>
              <button
                type="button"
                className="primary"
                title="可关闭面板并从状态栏查看下载进度"
                onClick={() => void (manual ? startDownload() : startDownloadInBackground())}
              >
                后台下载
              </button>
            </>
          )}
          {snapshot.phase === 'downloading' && (
            <button type="button" onClick={() => void cancelDownload()}>
              取消下载
            </button>
          )}
          {failure && (
            <>
              <button type="button" onClick={close}>
                关闭
              </button>
              <button type="button" className="primary" onClick={() => void retryPackage()}>
                {failureActions[failure]}
              </button>
            </>
          )}
          {!failure && snapshot.phase === 'failed' && !snapshot.error?.retryable && (
            <button type="button" className="primary" onClick={() => void check()}>
              重新检查更新
            </button>
          )}
          {!failure && snapshot.phase === 'failed' && snapshot.error?.retryable && (
            <button
              type="button"
              className="primary"
              onClick={() => void (snapshot.availableRelease ? startDownload() : check())}
            >
              重试
            </button>
          )}
          {(snapshot.phase === 'idle' || snapshot.phase === 'disabled') && (
            <button
              type="button"
              className="primary"
              disabled={snapshot.phase === 'disabled'}
              onClick={() => void check()}
            >
              <IconRefresh size={14} />
              检查更新
            </button>
          )}
          {snapshot.phase === 'checking' && (
            <button type="button" disabled>
              正在检查…
            </button>
          )}
          {guide &&
            (guide.step === 'confirm' ? (
              <>
                <button
                  type="button"
                  disabled={manualInstallerBusy}
                  onClick={() => void manualAction('back')}
                >
                  返回
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={manualInstallerBusy}
                  onClick={() => void manualAction('confirmQuit')}
                >
                  退出并去替换
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={manualInstallerBusy}
                  onClick={() => void openManualInstaller()}
                >
                  再次打开安装包
                </button>
                <button type="button" disabled={manualInstallerBusy} onClick={close}>
                  稍后自己退出
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={manualInstallerBusy}
                  onClick={() =>
                    void manualAction(guide.step === 'work' ? 'recheck' : 'requestQuit')
                  }
                >
                  {guide.step === 'work' ? '重新检查' : '退出 Studio'}
                </button>
              </>
            ))}
          {newer && release && (
            <>
              <button type="button" onClick={close}>
                稍后安装
              </button>
              <button
                type="button"
                onClick={() => void (manual ? openManualInstaller() : installAndRestart())}
              >
                {manual ? `仍打开 v${release.version} 安装包` : `仍安装 v${release.version}`}
              </button>
              <button type="button" className="primary" onClick={() => void startDownload()}>
                下载 v{newer.version}
              </button>
            </>
          )}
          {normalReady && (
            <>
              {!preparation && (
                <button
                  type="button"
                  className="update-task-recheck"
                  disabled={manualInstallerBusy || installBusy || refreshing}
                  onClick={() => void check()}
                >
                  <IconRefresh size={14} />
                  {refreshing ? '正在检查…' : '检查更新'}
                </button>
              )}
              {tasks && !retry && (
                <button
                  type="button"
                  className="update-task-recheck"
                  disabled={installBusy || manualInstallerBusy}
                  onClick={() => void installAndRestart()}
                >
                  重新检查
                </button>
              )}
              <button
                type="button"
                disabled={manualInstallerBusy || installBusy || refreshing}
                onClick={close}
              >
                稍后安装
              </button>
              {!tasks && (
                <button
                  type="button"
                  className={snapshot.canInstallAutomatically && !verifying ? undefined : 'primary'}
                  disabled={manualInstallerBusy || installBusy || refreshing}
                  onClick={() => void openManualInstaller()}
                >
                  {manualInstallerBusy ? '正在安全检查…' : '打开安装包'}
                </button>
              )}
              {dirty ? (
                <button
                  type="button"
                  className="primary"
                  disabled={installBusy || manualInstallerBusy}
                  onClick={() => {
                    close()
                    void activateOrFocusTab(dirty.id, revealTabFromConversation)
                  }}
                >
                  查看文档
                </button>
              ) : retry ? (
                <button
                  type="button"
                  className="primary"
                  disabled={installBusy || manualInstallerBusy}
                  onClick={() => void installAndRestart()}
                >
                  重新检查
                </button>
              ) : (
                tasks &&
                snapshot.canInstallAutomatically && (
                  <button
                    type="button"
                    className="primary"
                    disabled={manualInstallerBusy || installBusy || !canStopTasks(preparation)}
                    onClick={() => void stopTasksAndInstall()}
                  >
                    {installBusy ? '正在核实…' : `停止 ${tasks.length} 项并重启`}
                  </button>
                )
              )}
              {snapshot.canInstallAutomatically && endableCount > 0 && (
                <button
                  type="button"
                  disabled={manualInstallerBusy || installBusy || refreshing}
                  onClick={() => void endTerminalsAndInstall()}
                >
                  结束这些命令并安装
                </button>
              )}
              {snapshot.canInstallAutomatically && !tasks && !verifying && (
                <button
                  type="button"
                  className="primary"
                  disabled={manualInstallerBusy || installBusy || refreshing}
                  onClick={() => void installAndRestart()}
                >
                  {installBusy
                    ? '正在检查…'
                    : preparation?.ok
                      ? '确认安装并重启'
                      : endableCount > 0
                        ? '重新检查'
                        : '安装并重启'}
                </button>
              )}
            </>
          )}
          {!busy && (snapshot.phase === 'idle' || snapshot.phase === 'disabled') && (
            <button type="button" onClick={close}>
              关闭
            </button>
          )}
        </footer>
      </section>
    </div>
  )
}

function UpdateMessage({ title, detail }: { title: string; detail: string }): React.ReactElement {
  return (
    <div className="update-message">
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

async function viewTerminal(sessionId: string, close: () => void): Promise<void> {
  try {
    await viewTerminalSession(sessionId)
    close()
  } catch (error) {
    useToastStore
      .getState()
      .show(error instanceof Error ? error.message : '没能打开这个终端', 'error')
  }
}
