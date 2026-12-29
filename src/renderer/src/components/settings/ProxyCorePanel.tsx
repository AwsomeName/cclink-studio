import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProxyCoreNode, ProxyCoreStatus } from '../../../../shared/ipc/settings'
import type { RuntimeResourceStatus } from '../../../../shared/ipc/runtime-components'

const COMPONENT_ID = 'proxy-core-mihomo' as const

import type { useInlineAction } from './web-search-access'

export type SubscriptionTarget = {
  host: string | null
  mode: import('@shared/network-proxy').NetworkProxyMode
}
function phaseLabel(status: ProxyCoreStatus): string {
  switch (status.phase) {
    case 'running':
      return `运行中 · mihomo ${status.runningVersion} · ${status.nodeCount} 个节点`
    case 'starting':
      return '启动中…'
    case 'failed':
      return '已停止'
    default:
      return '未启动'
  }
}

/**
 * ADR 0031 “内置内核”模式的设置面板。
 * modeApplied=false 表示用户刚在下拉里选了内置内核但还没点“应用”。
 */
export function ProxyCorePanel({
  appliedMode,
  onReadinessChange,
  action,
  remove,
  refreshStatus,
  onStart,
}: {
  action: ReturnType<typeof useInlineAction<SubscriptionTarget>>
  remove: (current: () => boolean) => Promise<string | void>
  refreshStatus: (current: () => boolean) => Promise<void>
  onStart: () => void
  appliedMode: SubscriptionTarget['mode']
  onReadinessChange: (ready: boolean) => void
}): React.ReactElement {
  const modeApplied = appliedMode === 'core'
  const [core, setCore] = useState<ProxyCoreStatus | null>(null)
  const [resource, setResource] = useState<RuntimeResourceStatus | null>(null)
  const [subscription, setSubscription] = useState('')
  const [nodes, setNodes] = useState<ProxyCoreNode[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [nodeError, setNodeError] = useState('')
  const [failed, setFailed] = useState(false)
  const reads = useRef(0)
  const live = useRef(false)
  const poll = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const refresh = useCallback(async () => {
    const id = ++reads.current
    try {
      const [next, resources] = await Promise.all([
        window.cclinkStudio.settings.getProxyCoreStatus(),
        window.cclinkStudio.runtimeComponents.listRuntimeResources(),
      ])
      if (id !== reads.current) return
      setCore(next)
      setResource(resources.find((item) => item.componentId === COMPONENT_ID) ?? null)
      setFailed(false)
      try {
        const listed =
          next.phase === 'running' ? await window.cclinkStudio.settings.listProxyCoreNodes() : null
        if (id !== reads.current) return
        if (listed && !listed.success) throw Error(listed.error ?? '节点读取失败')
        setNodes(listed?.nodes ?? [])
        setSelected(listed?.selected ?? null)
        setNodeError('')
      } catch (e) {
        if (id === reads.current) setNodeError(e instanceof Error ? e.message : String(e))
      }
    } catch (e) {
      if (id === reads.current) {
        setFailed(true)
        throw e
      }
    }
  }, [])
  const { run, show, prompt, discardSuccess } = action
  useEffect(() => {
    if (nodeError || failed || core?.error) discardSuccess()
  }, [nodeError, failed, core?.error, discardSuccess, action.busy])
  useEffect(() => {
    live.current = true
    void refresh().catch((e) => {
      if (live.current) console.warn('代理内核状态读取失败', e)
    })
    return () => {
      live.current = false
      reads.current++
      clearInterval(poll.current)
    }
  }, [refresh, modeApplied])
  useEffect(() => {
    if (core?.phase !== 'starting' || busy || failed) return
    const timer = setTimeout(
      () =>
        void refresh().catch((e) => {
          if (live.current) console.warn('代理内核状态读取失败', e)
        }),
      1000,
    )
    return () => clearTimeout(timer)
  }, [core, refresh, busy, failed])
  useEffect(() => {
    if (prompt && (failed || prompt.host !== core?.subscriptionHost))
      void run('core', async () => {
        throw Error('订阅已变更或暂时无法核对，请重新确认')
      })
  }, [core, failed, prompt, run])
  const installed = Boolean(core?.installedVersion)
  const hasSubscription = Boolean(core?.subscriptionHost)
  useEffect(
    () => onReadinessChange(!failed && !!core?.available && installed && hasSubscription),
    [core, failed, installed, hasSubscription, onReadinessChange],
  )
  const operate = (kind: string, work: (current: () => boolean) => Promise<string | void>) =>
    run('core', async (current) => {
      onStart()
      setBusy(kind)
      reads.current++
      let error = '',
        message: string | void = undefined
      try {
        message = await work(current)
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
      } finally {
        clearInterval(poll.current)
        try {
          if (current()) {
            const results = await Promise.allSettled([
              refreshStatus(current),
              ...(live.current ? [refresh()] : []),
            ])
            for (const result of results)
              if (result.status === 'rejected') error += ' 刷新失败：' + String(result.reason)
          }
        } finally {
          if (current() && live.current) setBusy(null)
        }
      }
      if (error) throw Error(error)
      return message
    })
  const install = () =>
    operate('install', async (current) => {
      const api = window.cclinkStudio.runtimeComponents
      let tick = 0
      poll.current = setInterval(() => {
        const id = ++tick
        void api
          .listRuntimeResources()
          .then((resources) => {
            if (current() && live.current && id === tick)
              setResource(resources.find((item) => item.componentId === COMPONENT_ID) ?? null)
          })
          .catch((e) => {
            if (current() && live.current && id === tick) setFailed(true)
            console.warn('下载进度读取失败', e)
          })
      }, 500)
      try {
        const result = await api.installRuntimeResource(COMPONENT_ID)
        if (!result.success) throw Error(result.error ?? '安装失败')
        return '内核已安装并通过校验。'
      } finally {
        tick++
        clearInterval(poll.current)
      }
    })
  const saveSubscription = () =>
    operate('save', async (current) => {
      const result = await window.cclinkStudio.settings.saveProxyCoreSubscription(
        subscription.trim(),
      )
      if (!result.success) throw Error(result.error ?? '保存失败')
      if (current() && live.current) setSubscription('')
      return (
        '订阅已保存。' +
        (modeApplied
          ? result.status.phase === 'running'
            ? '内核运行中。'
            : '请核对运行状态。'
          : '请应用代理模式。')
      )
    })
  const restart = () =>
    operate('restart', async () => {
      const result = await window.cclinkStudio.settings.restartProxyCore()
      if (!result.success) throw Error(result.error ?? '重启失败')
      return result.status.phase === 'running' ? '内核运行中。' : '已请求启动，请核对运行状态。'
    })
  const selectNode = (name: string) =>
    operate('select', async () => {
      const result = await window.cclinkStudio.settings.selectProxyCoreNode(name)
      if (!result.success) throw Error(result.error ?? '切换节点失败')
    })
  const retryCore = failed && (
    <div className="proxy-row">
      内核状态读取失败
      <button className="st-button" onClick={() => void operate('refresh', async () => undefined)}>
        重试读取内核
      </button>
    </div>
  )
  if (!core) return retryCore || <p>正在读取内核状态…</p>
  if (!core.available && retryCore) return retryCore
  if (core && !core.available) {
    return (
      <div className="proxy-row">
        <span className="settings-description">
          当前平台暂不支持内置代理内核，请使用“使用代理”模式。
        </span>
      </div>
    )
  }

  const progress = resource?.progress
  const installLabel =
    busy === 'install'
      ? progress?.totalBytes
        ? `下载中 ${Math.round((progress.receivedBytes / progress.totalBytes) * 100)}%`
        : '安装中…'
      : '安装内核'

  return (
    <>
      {retryCore}
      <p className="settings-description">
        只导入你自己的订阅；Studio 不提供、不推荐任何节点。内核只监听本机，只代理 Studio 自己。
      </p>
      <div className="proxy-row">
        <div className="settings-label">
          <span>代理内核</span>
          <span className="settings-description">
            {installed
              ? `mihomo ${core?.installedVersion} 已安装（官方发布，固定哈希校验）`
              : '未安装 · 从 mihomo 官方 GitHub Release 下载约 20 MB'}
          </span>
        </div>
        <div className="settings-control">
          {!installed && (
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null}
              onClick={() => void install()}
            >
              {installLabel}
            </button>
          )}
        </div>
      </div>

      <div className="proxy-row">
        <div className="settings-label">
          <span>订阅链接</span>
          <span className="settings-description">
            {hasSubscription
              ? `已保存：${core?.subscriptionHost}（链接本身保存在本机凭证文件，不显示）`
              : '粘贴机场或自建服务给你的订阅链接（Clash 格式或常见节点列表）'}
          </span>
        </div>
        <div className="settings-control" style={{ display: 'flex', gap: 8 }}>
          <input
            className="settings-input"
            type="password"
            aria-label="订阅链接"
            placeholder={hasSubscription ? '粘贴新链接以更换' : 'https://…'}
            value={subscription}
            onChange={(event) => setSubscription(event.target.value)}
          />
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={busy !== null || !subscription.trim()}
            onClick={() => void saveSubscription()}
          >
            {busy === 'save' ? '保存中…' : '保存订阅'}
          </button>
          {hasSubscription && (
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null}
              onClick={() => {
                onStart()
                show({ host: core?.subscriptionHost ?? null, mode: appliedMode })
              }}
            >
              删除
            </button>
          )}
        </div>
      </div>

      {prompt && (
        <div className="st-actions" role="group">
          删除订阅并停止内核？{modeApplied && '将改为关闭代理，按本机原有设置联网。'}
          <button onClick={() => show(null)}>取消</button>
          <button className="st-danger-confirm" onClick={() => void operate('clear', remove)}>
            确认删除
          </button>
        </div>
      )}
      {modeApplied && core && (
        <div className="proxy-row">
          <div className="settings-label">
            <span>运行状态</span>
            <span
              className="settings-description"
              style={core.error ? { color: 'var(--st-danger)' } : undefined}
            >
              {phaseLabel(core)}
              {core.error ? ` · ${core.error}` : ''}
            </span>
          </div>
          <div className="settings-control">
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={busy !== null || !installed || !hasSubscription}
              onClick={() => void restart()}
            >
              {busy === 'restart' ? '重启中…' : core.phase === 'running' ? '重启内核' : '启动内核'}
            </button>
          </div>
        </div>
      )}

      {modeApplied && nodeError && !failed && (
        <div className="proxy-row">
          {!prompt && !action.failure && (
            <span role="alert">节点读取失败，已有列表仅供参考。{nodeError}</span>
          )}
          <button
            className="st-button"
            disabled={action.busy}
            onClick={() => void operate('refresh', async () => undefined)}
          >
            重试读取节点
          </button>
        </div>
      )}
      {modeApplied && nodes.length > 0 && (
        <div className="proxy-row">
          <div className="settings-label">
            <span>节点</span>
            <span className="settings-description">
              默认“自动选择”按延迟择优；也可以固定一个节点。
            </span>
          </div>
          <div className="settings-control">
            <select
              className="settings-select"
              aria-label="节点"
              value={selected ?? ''}
              disabled={busy !== null || !!nodeError || failed}
              onChange={(event) => void selectNode(event.target.value)}
            >
              {nodes.map((node) => (
                <option key={node.name} value={node.name}>
                  {node.name}
                  {node.delayMs ? ` · ${node.delayMs}ms` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </>
  )
}
