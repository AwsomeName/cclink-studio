import { useCallback, useEffect, useState } from 'react'
import { EXTERNAL_TOOL_IDS, type ExternalToolStatus } from '@shared/external-tools'
import { useSettingsStore } from '../../stores/settings-store'
import { ExternalToolCard } from './ExternalToolCard'

/** 设置 > 组件管理 › 外部工具: every third-party program, detected once and re-checked on demand. */
export function ExternalToolsSection({
  focusHost,
  onHost,
}: { focusHost?: boolean; onHost?: () => void } = {}): React.ReactElement {
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const [statuses, setStatuses] = useState<ExternalToolStatus[] | null>(null)
  const [checkingAll, setCheckingAll] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.cclinkStudio.runtimeComponents
      .listExternalTools()
      .then((list) => {
        if (!cancelled) setStatuses(list)
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const replace = useCallback((next: ExternalToolStatus): void => {
    setStatuses((current) =>
      current ? current.map((item) => (item.id === next.id ? next : item)) : current,
    )
  }, [])

  const checkAll = async (): Promise<void> => {
    setCheckingAll(true)
    setError(null)
    try {
      const api = window.cclinkStudio.runtimeComponents
      setStatuses(await Promise.all(EXTERNAL_TOOL_IDS.map((id) => api.checkExternalTool(id))))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCheckingAll(false)
    }
  }

  return (
    <section className="external-tools-section" aria-label="外部工具">
      <header>
        <div>
          <strong>外部工具</strong>
          <p className="settings-description">
            {
              'Studio 会用到、但不随安装包提供的程序。缺少某个工具时只有对应功能不可用；标有“一键安装”的，在你点击后下载官方版本、校验文件摘要和相应的发行签名后安装，其余只检测和引导；Studio 不会替你输入密码。'
            }
          </p>
        </div>
        <button
          type="button"
          className="settings-secondary-btn"
          disabled={checkingAll}
          onClick={() => void checkAll()}
        >
          {checkingAll ? '检测中' : '全部重新检测'}
        </button>
      </header>
      {error && <p className="settings-description">{error}</p>}
      {EXTERNAL_TOOL_IDS.map((id) => (
        <ExternalToolCard
          key={id}
          toolId={id}
          focused={id === 'codexhost' && focusHost}
          link={
            id === 'codexhost' && onHost
              ? { label: focusHost ? '← 返回本机设置' : '前往 CodexHost 设置 →', action: onHost }
              : undefined
          }
          status={
            !statuses && focusHost && id === 'codexhost'
              ? undefined
              : checkingAll
                ? null
                : (statuses?.find((item) => item.id === id) ?? null)
          }
          onStatus={(next) => {
            replace(next)
            // FreeCAD's chosen path lives in settings; keep the CAD settings page in step.
            if (id === 'freecad') void loadSettings()
          }}
        />
      ))}
    </section>
  )
}
