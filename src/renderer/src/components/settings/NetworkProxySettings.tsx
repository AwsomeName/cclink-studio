import { useCallback, useEffect, useState } from 'react'
import type { AppSettings } from '../../../../shared/settings-constants'
import type { NetworkProxyStatus, NetworkProxyTestEntry } from '../../../../shared/ipc/settings'
import { parseNetworkProxyUrl, type NetworkProxyMode } from '../../../../shared/network-proxy'
import { useSettingsStore } from '../../stores/settings-store'
import { ProxyCorePanel } from './ProxyCorePanel'

const MODE_LABELS: Record<NetworkProxyMode, string> = {
  off: '关闭（默认）',
  manual: '使用代理',
  direct: '全部直连',
  core: '内置内核',
}

function describeStatus(status: NetworkProxyStatus | null): string {
  if (!status) return '读取中…'
  if (status.error) return status.error
  if (status.mode === 'manual') return `已生效：${status.proxyUrl}`
  if (status.mode === 'direct') return '已生效：全部直连，忽略系统代理'
  if (status.mode === 'core') return '已生效：内置内核'
  return '已关闭：Studio 不接管网络，浏览器和 Agent 按本机原有设置联网'
}

export function NetworkProxySettings({ settings }: { settings: AppSettings }): React.ReactElement {
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const [mode, setMode] = useState<NetworkProxyMode>(settings.networkProxyMode)
  const [url, setUrl] = useState(settings.networkProxyUrl)
  const [bypass, setBypass] = useState(settings.networkProxyBypass)
  const [status, setStatus] = useState<NetworkProxyStatus | null>(null)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(
    null,
  )
  const [busy, setBusy] = useState<'apply' | 'detect' | 'test' | null>(null)
  const [testEntries, setTestEntries] = useState<NetworkProxyTestEntry[]>([])
  const [coreReady, setCoreReady] = useState(false)
  const coreBlocked = mode === 'core' && !coreReady

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await window.cclinkStudio.settings.getNetworkProxyStatus())
    } catch (error) {
      setMessage({ kind: 'error', text: `读取代理状态失败：${String(error)}` })
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  const dirty =
    mode !== settings.networkProxyMode ||
    url.trim() !== settings.networkProxyUrl ||
    bypass !== settings.networkProxyBypass
  const urlCheck = mode === 'manual' ? parseNetworkProxyUrl(url) : null
  const urlError = urlCheck && !urlCheck.ok ? urlCheck.error : null

  const apply = async (): Promise<void> => {
    if (urlError) {
      setMessage({ kind: 'error', text: urlError })
      return
    }
    setBusy('apply')
    setMessage(null)
    setTestEntries([])
    const normalizedUrl = urlCheck?.ok ? urlCheck.proxy.url : url.trim()
    const ok = await updateSettings({
      networkProxyMode: mode,
      networkProxyUrl: normalizedUrl,
      networkProxyBypass: bypass,
    })
    if (ok) {
      setUrl(normalizedUrl)
      setMessage({
        kind: 'ok',
        text:
          mode === 'core'
            ? '已应用，内核已启动。浏览器立即生效；新开的终端和 Agent 会话使用新设置。'
            : '已应用。浏览器立即生效；新开的终端和 Agent 会话使用新设置。',
      })
    } else {
      setMessage({
        kind: 'error',
        text: useSettingsStore.getState().error ?? '保存失败，请检查代理地址。',
      })
    }
    await refreshStatus()
    setBusy(null)
  }

  const detect = async (): Promise<void> => {
    setBusy('detect')
    setMessage(null)
    try {
      const result = await window.cclinkStudio.settings.detectLocalProxy()
      if (result.found && result.url) {
        setMode('manual')
        setUrl(result.url)
        setMessage({
          kind: 'info',
          text: `检测到本机 ${result.url} 端口在监听，确认是你的代理后点“应用”。`,
        })
      } else {
        setMessage({
          kind: 'error',
          text: `没有检测到常见代理端口（${result.probedPorts.join('、')}），请手动填写。`,
        })
      }
    } catch (error) {
      setMessage({ kind: 'error', text: `检测失败：${String(error)}` })
    } finally {
      setBusy(null)
    }
  }

  const test = async (): Promise<void> => {
    setBusy('test')
    setMessage(null)
    setTestEntries([])
    try {
      const result = await window.cclinkStudio.settings.testNetworkProxy()
      setStatus(result.status)
      setTestEntries(result.entries)
    } catch (error) {
      setMessage({ kind: 'error', text: `测试失败：${String(error)}` })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="settings-section">
      <h2>网络与代理</h2>
      <p className="settings-description">
        默认关闭：Studio 不接管任何流量。开启后只控制 Studio
        自己的流量：内嵌浏览器、Agent、终端、git 和登录窗口，不修改系统代理；CCLink
        远程服务始终直连。
      </p>
      <div className="settings-group">
        <div className="settings-row">
          <div className="settings-label">
            <span>代理模式</span>
            <span className="settings-description">{describeStatus(status)}</span>
          </div>
          <div className="settings-control">
            <select
              className="settings-select"
              aria-label="代理模式"
              value={mode}
              onChange={(event) => setMode(event.target.value as NetworkProxyMode)}
            >
              {(Object.keys(MODE_LABELS) as NetworkProxyMode[]).map((value) => (
                <option key={value} value={value}>
                  {MODE_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {mode === 'core' && (
          <ProxyCorePanel
            modeApplied={settings.networkProxyMode === 'core'}
            onReadinessChange={setCoreReady}
          />
        )}

        {mode === 'manual' && (
          <>
            <div className="settings-row">
              <div className="settings-label">
                <span>代理地址</span>
                <span className="settings-description">
                  {urlError ??
                    '例如 http://127.0.0.1:7890。Clash 的混合端口请填 http://，Agent 只支持 HTTP 代理。'}
                </span>
              </div>
              <div className="settings-control">
                <input
                  className="settings-input"
                  aria-label="代理地址"
                  placeholder="http://127.0.0.1:7890"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-label">
                <span>直连名单</span>
                <span className="settings-description">
                  逗号或换行分隔，支持 *.example.com。localhost 和 127.0.0.1 始终直连。
                </span>
              </div>
              <div className="settings-control">
                <input
                  className="settings-input"
                  aria-label="直连名单"
                  placeholder="*.cn, intranet.local"
                  value={bypass}
                  onChange={(event) => setBypass(event.target.value)}
                />
              </div>
            </div>
          </>
        )}

        <div className="settings-row">
          <div className="settings-label">
            <span>操作</span>
            {status?.warning && <span className="settings-description">{status.warning}</span>}
          </div>
          <div className="settings-control" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null}
              onClick={() => void detect()}
            >
              {busy === 'detect' ? '检测中…' : '检测本机代理'}
            </button>
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null || !dirty || urlError !== null || coreBlocked}
              title={coreBlocked ? '先安装内核并保存订阅' : undefined}
              onClick={() => void apply()}
            >
              {busy === 'apply' ? '应用中…' : '应用'}
            </button>
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null || dirty}
              title={dirty ? '先应用当前修改再测试' : undefined}
              onClick={() => void test()}
            >
              {busy === 'test' ? '测试中…' : '测试连接'}
            </button>
          </div>
        </div>

        {message && (
          <div className="settings-row" role="status">
            <span
              className="settings-description"
              style={{
                color:
                  message.kind === 'error'
                    ? 'var(--error-color)'
                    : message.kind === 'ok'
                      ? 'var(--success-color)'
                      : undefined,
              }}
            >
              {message.text}
            </span>
          </div>
        )}

        {testEntries.length > 0 && (
          <div className="settings-row" role="status" aria-label="连接测试结果">
            <div className="settings-label" style={{ width: '100%' }}>
              {testEntries.map((entry) => (
                <span key={entry.url} className="settings-description">
                  {entry.ok ? '✓' : '✗'} {entry.label}：
                  {entry.ok ? `HTTP ${entry.status} · ${entry.durationMs}ms` : entry.error}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
