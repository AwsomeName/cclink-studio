import { useState } from 'react'
import {
  DECLARATIVE_SETTINGS_FILE_NAMES,
  type DeclarativeSettingsFileName,
  type SettingsDeclarativeFileState,
  type SettingsDeclarativeFileStatus,
  type SettingsSyncDiagnosticsSnapshot,
  type SettingsSyncIssue,
} from '@shared/ipc/settings'
import { useSettingsStore } from '../../stores/settings-store'
import { openDeclarativeSettingsFileInWorkbench } from './settings-workspace-navigation'
import './diagnostics-settings.css'

const DECLARATIVE_FILE_Set = new Set<string>(DECLARATIVE_SETTINGS_FILE_NAMES)

function isDeclarativeSettingsFileName(file: string): file is DeclarativeSettingsFileName {
  return DECLARATIVE_FILE_Set.has(file)
}

const FILE_STATUS_LABELS: Readonly<Record<SettingsDeclarativeFileStatus, string>> = {
  synced: '已对齐',
  invalid: '待修正',
  blocked: '安全拦截',
  degraded: '待收敛 / 降级',
  uninitialized: '未初始化',
}

function needsRecoveryAction(
  status: SettingsDeclarativeFileStatus,
  issues: SettingsSyncIssue[],
): boolean {
  return status === 'invalid' || status === 'blocked' || status === 'degraded' || issues.length > 0
}

function formatSyncTimestamp(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString('zh-CN', { hour12: false })
}

export function SettingsSyncDiagnosticsView({
  diagnostics,
  variant,
  onAfterSyncChange,
}: {
  diagnostics: SettingsSyncDiagnosticsSnapshot | null
  variant: 'banner' | 'table'
  onAfterSyncChange?: () => void
}): React.ReactElement | null {
  const restoreDeclarativeFile = useSettingsStore((state) => state.restoreDeclarativeFile)
  const reconcileDeclarativeFiles = useSettingsStore((state) => state.reconcileDeclarativeFiles)
  const [busyFile, setBusyFile] = useState<string | null>(null)
  const [reconciling, setReconciling] = useState(false)

  const handleOpenFile = (file: string): void => {
    if (!isDeclarativeSettingsFileName(file)) return
    void openDeclarativeSettingsFileInWorkbench(file)
  }

  const handleRestoreFile = async (file: string): Promise<void> => {
    if (!isDeclarativeSettingsFileName(file) || busyFile || reconciling) return
    const confirmed =
      typeof window === 'undefined' || typeof window.confirm !== 'function'
        ? true
        : window.confirm(
            `确认用当前 Studio 内存中的生效配置覆盖磁盘上的 ${file}？\n\n该文件中尚未通过校验的修改将被替换，此操作不可撤销。`,
          )
    if (!confirmed) return
    setBusyFile(file)
    try {
      await restoreDeclarativeFile(file)
      onAfterSyncChange?.()
    } finally {
      setBusyFile(null)
    }
  }

  const handleReconcile = async (): Promise<void> => {
    if (busyFile || reconciling) return
    setReconciling(true)
    try {
      await reconcileDeclarativeFiles()
      onAfterSyncChange?.()
    } finally {
      setReconciling(false)
    }
  }

  if (variant === 'banner') {
    if (!diagnostics) return null
    const issuesByFile = new Map<string, SettingsSyncIssue[]>()
    for (const issue of diagnostics.issues) {
      const list = issuesByFile.get(issue.file) ?? []
      list.push(issue)
      issuesByFile.set(issue.file, list)
    }
    const problemFiles = diagnostics.files.filter((entry) =>
      needsRecoveryAction(entry.status, issuesByFile.get(entry.file) ?? []),
    )
    const extraIssueFiles = [...issuesByFile.keys()].filter(
      (file) => !problemFiles.some((entry) => entry.file === file),
    )
    if (problemFiles.length === 0 && extraIssueFiles.length === 0) return null

    const allProblemFiles: Array<{
      file: string
      status: SettingsDeclarativeFileStatus
      issues: SettingsSyncIssue[]
    }> = [
      ...problemFiles.map((entry) => ({
        file: entry.file,
        status: entry.status,
        issues: issuesByFile.get(entry.file) ?? [],
      })),
      ...extraIssueFiles.map((file) => ({
        file,
        status: 'invalid' as const,
        issues: issuesByFile.get(file) ?? [],
      })),
    ]

    return (
      <div
        className="settings-error diagnostics-sync-banner"
        role="alert"
        data-settings-sync-issues="true"
      >
        <div className="diagnostics-sync-banner-head">
          <strong>设置文件热同步拦截（当前保留上次合法配置，原文件未覆盖）</strong>
          <button
            type="button"
            className="settings-secondary-btn"
            data-reconcile-declarative-files="true"
            disabled={reconciling || busyFile !== null}
            onClick={() => void handleReconcile()}
          >
            {reconciling ? '检查中…' : '重新检查'}
          </button>
        </div>
        {allProblemFiles.map(({ file, status, issues }) => (
          <div key={file} className="diagnostics-sync-banner-file" data-sync-issue-file={file}>
            <div className="diagnostics-sync-banner-issues">
              {issues.length > 0 ? (
                issues.map((issue, idx) => (
                  <div key={`${issue.file}:${issue.fieldPath}:${idx}`}>
                    <code>
                      {issue.file} › {issue.fieldPath}
                    </code>
                    ：{issue.message}
                  </div>
                ))
              ) : (
                <div>
                  <code>{file}</code>：{FILE_STATUS_LABELS[status]}
                </div>
              )}
            </div>
            {isDeclarativeSettingsFileName(file) && diagnostics.bound && (
              <div className="diagnostics-sync-file-actions">
                <button
                  type="button"
                  className="settings-secondary-btn"
                  data-open-declarative-file={file}
                  disabled={busyFile !== null}
                  onClick={() => handleOpenFile(file)}
                >
                  打开文件修正
                </button>
                <button
                  type="button"
                  className="settings-secondary-btn"
                  data-restore-declarative-file={file}
                  disabled={busyFile !== null || reconciling}
                  onClick={() => void handleRestoreFile(file)}
                >
                  {busyFile === file ? '恢复中…' : '恢复为当前生效配置'}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    )
  }

  const stateByFile = new Map<string, SettingsDeclarativeFileState>(
    (diagnostics?.files ?? []).map((entry) => [entry.file, entry]),
  )
  const issuesByFile = new Map<string, SettingsSyncIssue[]>()
  for (const issue of diagnostics?.issues ?? []) {
    const list = issuesByFile.get(issue.file) ?? []
    list.push(issue)
    issuesByFile.set(issue.file, list)
  }
  const rows: SettingsDeclarativeFileState[] = DECLARATIVE_SETTINGS_FILE_NAMES.map(
    (file) =>
      stateByFile.get(file) ?? {
        file,
        status: 'uninitialized',
        revision: null,
        updatedAt: null,
      },
  )

  return (
    <section
      className="diagnostics-sync-panel"
      aria-label="设置空间声明文件同步状态"
      data-settings-sync-files-table="true"
    >
      <div className="diagnostics-sync-panel-head">
        <div>
          <h3>设置空间声明文件（{DECLARATIVE_SETTINGS_FILE_NAMES.length} 项）</h3>
          <p className="settings-description">
            {diagnostics?.bound
              ? `目录：${diagnostics.workspacePath} · ${diagnostics.watching ? '双向热同步监听中' : '文件监听已降级'}`
              : '设置固定空间尚未首次绑定（当前使用 userData 快照运行）'}
          </p>
        </div>
        {diagnostics?.bound && (
          <button
            type="button"
            data-reconcile-declarative-files="true"
            disabled={reconciling || busyFile !== null}
            onClick={() => void handleReconcile()}
          >
            {reconciling ? '对账中…' : '立即对账'}
          </button>
        )}
      </div>

      <div className="diagnostics-sync-rows">
        {rows.map((entry) => {
          const fileIssues = issuesByFile.get(entry.file) ?? []
          const recoverable = needsRecoveryAction(entry.status, fileIssues)
          return (
            <div
              key={entry.file}
              className={`diagnostics-sync-row status-${entry.status}`}
              data-declarative-file-row={entry.file}
              data-declarative-file-status={entry.status}
            >
              <div className="diagnostics-sync-row-main">
                <div className="diagnostics-sync-row-meta">
                  <code>{entry.file}</code>
                  <span className={`diagnostics-sync-badge status-${entry.status}`}>
                    {FILE_STATUS_LABELS[entry.status]}
                  </span>
                  <span className="diagnostics-sync-digest">
                    摘要：{entry.revision ? entry.revision.slice(0, 8) : '—'}
                  </span>
                  <span className="diagnostics-sync-time">
                    更新：{formatSyncTimestamp(entry.updatedAt)}
                  </span>
                </div>
                {fileIssues.length > 0 && (
                  <div className="diagnostics-sync-row-issues">
                    {fileIssues.map((issue, idx) => (
                      <div key={`${issue.fieldPath}:${idx}`}>
                        <code>{issue.fieldPath}</code> [{issue.code}]：{issue.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {diagnostics?.bound && (
                <div className="diagnostics-sync-file-actions">
                  <button
                    type="button"
                    data-open-declarative-file={entry.file}
                    disabled={busyFile !== null}
                    onClick={() => handleOpenFile(entry.file)}
                  >
                    打开文件修正
                  </button>
                  {recoverable && (
                    <button
                      type="button"
                      data-restore-declarative-file={entry.file}
                      disabled={busyFile !== null || reconciling}
                      onClick={() => void handleRestoreFile(entry.file)}
                    >
                      {busyFile === entry.file ? '恢复中…' : '恢复为当前生效配置'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
