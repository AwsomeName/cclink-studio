import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProxyCoreNode, ProxyCoreStatus } from '../../../../shared/ipc/settings'
import type { RuntimeResourceStatus } from '../../../../shared/ipc/runtime-components'

const COMPONENT_ID = 'proxy-core-mihomo' as const

type Feedback = { kind: 'ok' | 'error'; text: string } | null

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
  modeApplied,
  onReadinessChange,
}: {
  modeApplied: boolean
  onReadinessChange: (ready: boolean) => void
}): React.ReactElement {
  const [core, setCore] = useState<ProxyCoreStatus | null>(null)
  const [resource, setResource] = useState<RuntimeResourceStatus | null>(null)
  const [subscription, setSubscription] = useState('')
  const [nodes, setNodes] = useState<ProxyCoreNode[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState<'install' | 'save' | 'clear' | 'restart' | 'select' | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refresh = useCallback(async () => {
    const [nextCore, resources] = await Promise.all([
      window.cclinkStudio.settings.getProxyCoreStatus(),
      window.cclinkStudio.runtimeComponents.listRuntimeResources(),
    ])
    setCore(nextCore)
    setResource(resources.find((item) => item.componentId === COMPONENT_ID) ?? null)
    if (nextCore.phase === 'running') {
      const listed = await window.cclinkStudio.settings.listProxyCoreNodes()
      if (listed.success) {
        setNodes(listed.nodes)
        setSelected(listed.selected)
      }
    } else {
      setNodes([])
      setSelected(null)
    }
    return nextCore
  }, [])

  // 切换并应用“内置内核”模式后内核才启动，需要重新读取状态。
  useEffect(() => {
    void refresh()
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [refresh, modeApplied])

  // 内核在后台启动/自动重启时，状态会变化；启动中时轮询直到稳定。
  useEffect(() => {
    if (core?.phase !== 'starting') return
    pollTimer.current = setTimeout(() => void refresh(), 1_000)
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [core, refresh])

  const installed = Boolean(core?.installedVersion)
  const hasSubscription = Boolean(core?.subscriptionHost)
  useEffect(() => {
    onReadinessChange(installed && hasSubscription)
  }, [installed, hasSubscription, onReadinessChange])

  const install = async (): Promise<void> => {
    setBusy('install')
    setFeedback(null)
    const poll = setInterval(() => {
      void window.cclinkStudio.runtimeComponents.listRuntimeResources().then((resources) => {
        setResource(resources.find((item) => item.componentId === COMPONENT_ID) ?? null)
      })
    }, 500)
    try {
      const result =
        await window.cclinkStudio.runtimeComponents.installRuntimeResource(COMPONENT_ID)
      setResource(result.status)
      setFeedback(
        result.success
          ? { kind: 'ok', text: '内核已安装，并通过了官方发布哈希校验。' }
          : { kind: 'error', text: `安装失败：${result.error ?? '未知错误'}` },
      )
    } finally {
      clearInterval(poll)
      await refresh()
      setBusy(null)
    }
  }

  const saveSubscription = async (): Promise<void> => {
    setBusy('save')
    setFeedback(null)
    try {
      const result = await window.cclinkStudio.settings.saveProxyCoreSubscription(subscription)
      setCore(result.status)
      if (result.success) {
        setSubscription('')
        setFeedback({
          kind: 'ok',
          text: modeApplied ? '订阅已保存，内核已按新订阅重启。' : '订阅已保存。',
        })
      } else setFeedback({ kind: 'error', text: result.error ?? '保存失败' })
    } finally {
      await refresh()
      setBusy(null)
    }
  }

  const clearSubscription = async (): Promise<void> => {
    setBusy('clear')
    setFeedback(null)
    try {
      await window.cclinkStudio.settings.clearProxyCoreSubscription()
      setFeedback({ kind: 'ok', text: '订阅已删除，内核已停止。' })
    } finally {
      await refresh()
      setBusy(null)
    }
  }

  const restart = async (): Promise<void> => {
    setBusy('restart')
    setFeedback(null)
    try {
      const result = await window.cclinkStudio.settings.restartProxyCore()
      setFeedback(
        result.success
          ? { kind: 'ok', text: '内核已重启。' }
          : { kind: 'error', text: result.error ?? '重启失败' },
      )
    } finally {
      await refresh()
      setBusy(null)
    }
  }

  const selectNode = async (name: string): Promise<void> => {
    setBusy('select')
    setFeedback(null)
    try {
      const result = await window.cclinkStudio.settings.selectProxyCoreNode(name)
      if (result.success) {
        setNodes(result.nodes)
        setSelected(result.selected)
      } else setFeedback({ kind: 'error', text: result.error ?? '切换节点失败' })
    } finally {
      setBusy(null)
    }
  }

  if (core && !core.available) {
    return (
      <div className="settings-row">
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
      <p className="settings-description">
        只导入你自己的订阅；Studio 不提供、不推荐任何节点。内核只监听本机，只代理 Studio 自己。
      </p>
      <div className="settings-row">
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

      <div className="settings-row">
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
              onClick={() => void clearSubscription()}
            >
              删除
            </button>
          )}
        </div>
      </div>

      {modeApplied && core && (
        <div className="settings-row">
          <div className="settings-label">
            <span>运行状态</span>
            <span
              className="settings-description"
              style={core.error ? { color: 'var(--error-color)' } : undefined}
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

      {modeApplied && nodes.length > 0 && (
        <div className="settings-row">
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
              disabled={busy !== null}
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

      {feedback && (
        <div className="settings-row" role="status">
          <span
            className="settings-description"
            style={{
              color: feedback.kind === 'error' ? 'var(--error-color)' : 'var(--success-color)',
            }}
          >
            {feedback.text}
          </span>
        </div>
      )}
    </>
  )
}
