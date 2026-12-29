import { useCallback, useEffect, useState } from 'react'
import type { AppSettings } from '../../../../shared/settings-constants'
import type { NetworkProxyStatus, NetworkProxyTestEntry } from '../../../../shared/ipc/settings'
import { parseNetworkProxyUrl, type NetworkProxyMode } from '../../../../shared/network-proxy'
import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../common/Toast'
import { ProxyCorePanel, type SubscriptionTarget } from './ProxyCorePanel'

import { revealInline, useInlineAction } from './web-search-access'
import './network-proxy-settings.css'
const MODE_LABELS: Record<NetworkProxyMode, string> = {
  off: '关闭（默认）',
  manual: '使用代理',
  direct: '全部直连',
  core: '内置内核',
}

function proxyConfig(settings: AppSettings) {
  return JSON.stringify([
    settings.networkProxyMode,
    settings.networkProxyUrl,
    settings.networkProxyBypass,
  ])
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
  const [draftMode, setMode] = useState<NetworkProxyMode>()
  const [draftUrl, setUrl] = useState<string>()
  const [draftBypass, setBypass] = useState<string>()
  const mode = draftMode ?? settings.networkProxyMode
  const url = draftUrl ?? settings.networkProxyUrl
  const bypass = draftBypass ?? settings.networkProxyBypass
  const config = proxyConfig(settings)
  const [reading, setReading] = useState<{
    config: string
    status: NetworkProxyStatus | null
    stale?: boolean
    entries?: NetworkProxyTestEntry[]
  }>()
  const checked = reading?.config === config ? reading : undefined
  const status = checked?.status ?? null
  const stale = !!checked?.stale
  const testEntries = checked?.entries ?? []
  const clearTests = () =>
    setReading((prev) => (prev?.entries ? { ...prev, entries: undefined } : prev))
  const action = useInlineAction<SubscriptionTarget>()
  const { run, busy, show, feedback, discardSuccess } = action
  useEffect(() => {
    if (status?.error || stale) discardSuccess()
  }, [status?.error, stale, discardSuccess, busy])
  const [coreReady, setCoreReady] = useState(false)
  const coreBlocked = mode === 'core' && !coreReady
  const refreshStatus = useCallback(
    async (current: () => boolean, key = config) => {
      try {
        const next = await window.cclinkStudio.settings.getNetworkProxyStatus()
        if (current()) setReading({ config: key, status: next })
      } catch (e) {
        if (current())
          setReading((prev) => ({
            config: key,
            status: prev?.config === key ? prev.status : null,
            stale: true,
          }))
        throw Error('读取代理状态失败：' + String(e))
      }
    },
    [config],
  )
  const { prompt } = action
  useEffect(() => {
    if (busy || checked) return
    void run('network', async (current) => {
      await refreshStatus(current)
      if (prompt && prompt.mode !== settings.networkProxyMode)
        throw Error('代理模式已变更，请重新确认')
    })
  }, [busy, checked, run, refreshStatus, prompt, settings.networkProxyMode])
  const clear = () => {
    show(null)
    clearTests()
  }
  const dirty =
    mode !== settings.networkProxyMode ||
    url.trim() !== settings.networkProxyUrl ||
    bypass !== settings.networkProxyBypass
  const urlCheck = mode === 'manual' ? parseNetworkProxyUrl(url) : null
  const urlError = urlCheck && !urlCheck.ok ? urlCheck.error : null

  const save = async (patch: Partial<AppSettings>) => {
    try {
      if (!(await updateSettings(patch)))
        throw Error(useSettingsStore.getState().error ?? '代理设置保存失败')
    } catch (e) {
      useSettingsStore.getState().clearError()
      throw e
    }
  }
  const apply = () =>
    run('network', async (current) => {
      clearTests()
      if (urlError) throw Error(urlError)
      const normalizedUrl = urlCheck?.ok ? urlCheck.proxy.url : url.trim()
      await save({
        ...(draftMode !== undefined && { networkProxyMode: mode }),
        ...(draftUrl !== undefined && { networkProxyUrl: normalizedUrl }),
        ...(draftBypass !== undefined && { networkProxyBypass: bypass }),
      })
      if (!current()) return
      setUrl(undefined)
      setMode(undefined)
      setBypass(undefined)
      await refreshStatus(current, proxyConfig(useSettingsStore.getState().settings))
      return '已保存。浏览器使用当前生效设置，新开的终端和 Agent 会话使用新设置。'
    })
  const detect = () =>
    run('network', async (current) => {
      clearTests()
      const result = await window.cclinkStudio.settings.detectLocalProxy()
      if (!result.found || !result.url)
        throw Error('没有检测到常见代理端口（' + result.probedPorts.join('、') + '），请手动填写。')
      if (current()) {
        setMode('manual')
        setUrl(result.url)
      }
      return '检测到本机 ' + result.url + ' 端口在监听，确认是你的代理后点“应用”。'
    })
  const test = () =>
    run('network', async (current) => {
      clearTests()
      const result = await window.cclinkStudio.settings.testNetworkProxy()
      if (current()) {
        setReading({ config, status: result.status, entries: result.entries })
      }
    })
  const remove = async (current: () => boolean) => {
    if (!prompt) return
    const api = window.cclinkStudio.settings
    const verify = async (mode: NetworkProxyMode) => {
      const [runtime, core] = await Promise.all([
        api.getNetworkProxyStatus(),
        api.getProxyCoreStatus(),
      ])
      if (
        useSettingsStore.getState().settings.networkProxyMode !== mode ||
        runtime.mode !== mode ||
        core.subscriptionHost !== prompt.host ||
        !prompt.host
      )
        throw Error('代理模式或订阅已变更，请重新确认')
    }
    await verify(prompt.mode)
    if (!current()) return
    let disabled = false
    try {
      if (prompt.mode === 'core') {
        await save({ networkProxyMode: 'off' })
        disabled = true
        if (current()) setMode(undefined)
        // 关闭已持久化，后续核验与删除不依赖面板的挂载状态。
        await verify('off')
      }
      const result = await api.clearProxyCoreSubscription()
      if (!result.success || result.status.subscriptionHost)
        throw Error(result.error ?? '订阅未删除，请重试')
      return '订阅已删除，内核已停止。'
    } catch (e) {
      const message =
        (disabled ? '已关闭代理，订阅未删除。' : '') + (e instanceof Error ? e.message : String(e))
      if (!current()) useToastStore.getState().show(message, 'error')
      throw Error(message)
    }
  }
  return (
    <section className="settings-section st-surface proxy-settings">
      <h2>网络与代理</h2>
      <span className="proxy-badge">
        {stale
          ? '上次读取，待刷新'
          : status
            ? status.error
              ? '生效异常'
              : MODE_LABELS[status.mode]
            : '正在核对状态'}
      </span>
      <p className="settings-description">
        默认关闭：Studio 不接管任何流量。开启后只控制 Studio
        自己的流量：内嵌浏览器、Agent、终端、git 和登录窗口，不修改系统代理；CCLink
        远程服务始终直连。
      </p>
      <fieldset className="st-card" disabled={busy} onChangeCapture={clear}>
        <div className="proxy-row">
          <div className="settings-label">
            <span>代理模式</span>
            <span className="settings-description">
              {stale && status ? '上次核对结果：' : ''}
              {stale && !status ? '代理状态读取失败' : describeStatus(status)}
            </span>
          </div>
          <div className="settings-control">
            <select
              className="settings-select"
              aria-label="代理模式"
              value={mode}
              onChange={(event) => {
                setCoreReady(false)
                setMode(event.target.value as NetworkProxyMode)
              }}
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
            appliedMode={settings.networkProxyMode}
            action={action}
            remove={remove}
            refreshStatus={(current) =>
              refreshStatus(current, proxyConfig(useSettingsStore.getState().settings))
            }
            onStart={clearTests}
            onReadinessChange={setCoreReady}
          />
        )}

        {mode === 'manual' && (
          <>
            <div className="proxy-row">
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
            <div className="proxy-row">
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

        <div className="proxy-row">
          <div className="settings-label">
            <span>{busy ? '处理中…' : dirty ? '有未应用的修改' : '操作'}</span>
            {status?.warning && <span className="settings-description">{status.warning}</span>}
          </div>
          <div className="settings-control" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy}
              onClick={() => void detect()}
            >
              检测本机代理
            </button>
            <button
              type="button"
              className="settings-secondary-btn st-primary"
              disabled={busy || !dirty || urlError !== null || coreBlocked}
              title={coreBlocked ? '先安装内核并保存订阅' : undefined}
              onClick={() => void apply()}
            >
              应用
            </button>
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy || dirty || !status || stale}
              title={dirty ? '先应用当前修改再测试' : undefined}
              onClick={() => void test()}
            >
              测试连接
            </button>
          </div>
        </div>

        {feedback('network')}
        {feedback('core')}
        {(stale || !status || status.error) && (
          <button
            className="st-button"
            disabled={busy}
            onClick={() => void run('network', refreshStatus)}
          >
            重试读取代理状态
          </button>
        )}
        {testEntries.length > 0 && (
          <div className="proxy-row" role="status" ref={revealInline} aria-label="连接测试结果">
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
      </fieldset>
    </section>
  )
}
