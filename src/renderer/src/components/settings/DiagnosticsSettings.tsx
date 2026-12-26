import './diagnostics-settings.css'
import { useEffect, useState } from 'react'
import type { SettingsSyncDiagnosticsSnapshot } from '@shared/ipc/settings'
import { useCommandStore } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { collectFrameworkDiagnosticReport } from '../../features/diagnostics/framework-diagnostic-report'
import { SettingsSyncDiagnosticsView } from './SettingsSyncDiagnosticsView'

/** A read projection of existing services, not a new capability/health owner. */
export function DiagnosticsSettings({
  navigate,
}: {
  navigate: (section: 'components' | 'model-usage' | 'provider-keys' | 'connections') => void
}): React.ReactElement {
  const storeSyncDiagnostics = useSettingsStore((state) => state.syncDiagnostics)
  const [fetchedSyncDiagnostics, setFetchedSyncDiagnostics] =
    useState<SettingsSyncDiagnosticsSnapshot | null>(null)
  const [report, setReport] = useState('')
  const [summary, setSummary] = useState<Array<{ title: string; value: string }>>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    void Promise.all([
      collectFrameworkDiagnosticReport(),
      Promise.allSettled([
        window.cclinkStudio.scheduledTasks.getRuntimeStatus().then((status) => ({
          title: '定时任务',
          value: `${status.state === 'ready' ? '可调度' : status.state === 'degraded' ? '暂不可调度' : '已停止'} · ${status.enabledCount} 个已启用 · ${status.queuedCount} 个排队${status.lastError ? ' · ' + status.lastError.message : ''}`,
        })),
        window.cclinkStudio.settings.getDownloadLocationStatus().then(({ mode, issue }) => ({
          title: '下载保存位置',
          value: issue
            ? issue.message
            : { system: '系统下载文件夹', custom: '自定义文件夹可写', ask: '每次下载前询问' }[mode],
        })),
        window.cclinkStudio.runtimeComponents.listRuntimeResources().then((resources) => ({
          title: '可选组件',
          value: `${resources.filter((item) => item.health === 'healthy').length} / ${resources.length} 项已安装且通过原服务检查；详情见组件管理`,
        })),
        (typeof window.cclinkStudio.settings.getSyncDiagnostics === 'function'
          ? window.cclinkStudio.settings.getSyncDiagnostics()
          : Promise.resolve(null)
        ).then((diag) => {
          if (alive) setFetchedSyncDiagnostics(diag)
          return {
            title: '设置配置同步',
            value:
              !diag || !diag.bound
                ? '设置固定空间尚未首次绑定（当前使用 userData 快照）'
                : diag.issues.length > 0
                  ? `有 ${diag.issues.length} 项配置拦截（${diag.issues.map((item) => `${item.file}:${item.fieldPath}`).join('、')}）`
                  : `${diag.watching ? '双向热同步正常' : '文件监听已降级'} · ${diag.files.filter((f) => f.status === 'synced').length} / ${diag.files.length} 个声明文件已对齐`,
          }
        }),
      ]),
    ])
      .then(([value, checks]) => {
        if (alive) {
          setReport(value)
          setSummary(
            checks.map((check, index) =>
              check.status === 'fulfilled'
                ? check.value
                : {
                    title: ['定时任务', '下载保存位置', '可选组件', '设置配置同步'][index],
                    value: '读取失败：' + String(check.reason),
                  },
            ),
          )
        }
      })
      .catch((reason) => {
        if (alive) setError(String(reason))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [revision])
  return (
    <section className="settings-section" aria-label="运行状态与诊断">
      <h2>运行状态与诊断</h2>
      <p className="settings-description">
        本机检查。各项状态由原服务返回，未配置不表示本地工作台不可用。报告已脱敏，不含会话正文、工具参数或凭证明文。
      </p>
      <div className="diagnostics-actions">
        <button onClick={() => navigate('components')}>组件状态与修复</button>{' '}
        <button onClick={() => navigate('provider-keys')}>管理服务商与密钥</button>{' '}
        <button onClick={() => navigate('model-usage')}>查看模型用量</button>
      </div>
      <div className="diagnostics-actions">
        <button disabled={loading} onClick={() => setRevision((value) => value + 1)}>
          刷新诊断
        </button>{' '}
        <button
          disabled={loading || !report}
          onClick={() =>
            void useCommandStore
              .getState()
              .executeCommand('diagnostics.copyFrameworkLogs', { source: 'toolbar' })
          }
        >
          复制脱敏诊断报告
        </button>
      </div>
      {loading && <p role="status">正在读取本机运行状态…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && (
        <div className="diagnostics-summary">
          {summary.map((item) => (
            <article key={item.title}>
              <strong>{item.title}</strong>
              <p>{item.value}</p>
            </article>
          ))}
        </div>
      )}
      <SettingsSyncDiagnosticsView
        diagnostics={storeSyncDiagnostics ?? fetchedSyncDiagnostics}
        variant="table"
        onAfterSyncChange={() => setRevision((value) => value + 1)}
      />
      <details className="diagnostics-details">
        <summary>查看脱敏诊断明细</summary>
        <pre aria-label="脱敏诊断报告">{report}</pre>
      </details>
    </section>
  )
}
