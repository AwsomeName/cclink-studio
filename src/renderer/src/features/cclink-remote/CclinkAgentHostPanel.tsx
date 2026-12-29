import { useCallback, useEffect, useState } from 'react'
import type {
  CclinkAgentHostPhase,
  CclinkAgentHostResult,
  CclinkAgentHostStatus,
} from '@shared/ipc/cclink-agent-host'
import { Toggle } from '../../components/common/Toggle'
import { useClaudeComponentStatusStore } from '../../stores/claude-component-status-store'
import { useAgentHostStatus, useAgentHostStatusStore } from './cclink-agent-host-status'
import { idSuffix } from './CclinkHostList'

import { useInlineAction } from '../../components/settings/web-search-access'
import './cclink-settings.css'

const PHASE_LABEL: Record<CclinkAgentHostPhase, string> = {
  disabled: '未开启',
  installing: '正在下载…',
  unpaired: '等待配对',
  starting: '正在连接…',
  online: '已连接，已配对设备可以使用这台电脑',
  waiting: '暂时未连接',
  conflict: '已有另一份 Agent 在运行',
  failed: '没有启动成功',
}

type Action = 'enable' | 'disable' | 'pair' | 'update' | 'restart' | 'reset'

/** 设置 → CCLink → 允许远程访问这台电脑（ADR 0059）。 */
export function CclinkAgentHostPanel(): React.ReactElement | null {
  const api = window.cclinkStudio.cclinkAgentHost
  const status = useAgentHostStatus()
  const claudeSdk = useClaudeComponentStatusStore((s) => s.claudeSdk)
  const sdkBusy = useClaudeComponentStatusStore((s) => s.sdkBusy)
  const runtimeBusy = useClaudeComponentStatusStore((s) => s.runtimeBusy)
  const claudeBusy = sdkBusy || runtimeBusy
  const refreshClaudeSdk = useClaudeComponentStatusStore((s) => s.refresh)
  const installClaudeSdk = useClaudeComponentStatusStore((s) => s.installSdk)
  const setStatus = (next: CclinkAgentHostStatus): void =>
    useAgentHostStatusStore.getState().set(next)

  useEffect(() => {
    void refreshClaudeSdk()
  }, [refreshClaudeSdk])
  const reveal = useCallback((el: HTMLElement | null) => {
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const [operation, setOperation] = useState<Action | null>(null)
  type Confirmation = 'enable' | 'disable' | 'restart' | 'reset'
  const action = useInlineAction<{ kind: Confirmation; agentId: string | null; enabled: boolean }>()
  const { prompt: target, feedback, discardSuccess, run: perform } = action
  const prompt = target?.kind
  const show = (kind: Confirmation | null, interrupt = false) =>
    action.show(
      kind && status ? { kind, agentId: status.agentId, enabled: status.enabled } : null,
      interrupt,
    )
  const targetChanged = (latest: CclinkAgentHostStatus | null) =>
    !!target &&
    (!latest ||
      target.enabled !== latest.enabled ||
      (target.agentId !== latest.agentId &&
        !(target.kind === 'disable' && target.agentId === null)) ||
      (target.kind === 'reset' && latest.phase === 'conflict'))
  const changed = targetChanged(status)
  useEffect(() => {
    if (changed)
      void perform(
        'host',
        async () => {
          throw Error('托管状态已变更，请重新确认')
        },
        true,
      )
  }, [changed, perform])
  const fault = status && ['waiting', 'failed', 'conflict'].includes(status.phase)
  useEffect(() => {
    if (fault || status?.updateError) discardSuccess()
  }, [fault, status?.updateError, discardSuccess, action.busy])
  const busy = action.busy ? (operation ?? 'other') : null
  const [paired, setPaired] = useState<string | null>()
  // The first pairing receipt can precede identification. Bind it once the host is known.
  useEffect(() => {
    if (paired === undefined || !status) return
    if (!status.enabled || (paired !== null && paired !== status.agentId)) setPaired(undefined)
    else if (paired === null && status.agentId) setPaired(status.agentId)
  }, [paired, status])
  const [pairing, setPairing] = useState(false)
  const confirming = prompt === 'enable'
  const resetting = prompt === 'reset'
  const [resetUnderstood, setResetUnderstood] = useState(false)
  const [setupCode, setSetupCode] = useState('')
  const run = (
    kind: Action,
    operation: () => Promise<CclinkAgentHostResult>,
    done?: (status: CclinkAgentHostStatus) => string,
  ) =>
    action.run(
      'host',
      async (current) => {
        setOperation(kind)
        if (kind === 'pair') setPaired(undefined)
        const before = useAgentHostStatusStore.getState().status
        try {
          if (targetChanged(before)) throw Error('托管状态已变更，请重新确认')
          const result = await operation()
          // A poll may already have observed a later phase while the request was in flight.
          if (!current() && kind === 'enable') return useAgentHostStatusStore.getState().refresh()
          if (useAgentHostStatusStore.getState().status === before) setStatus(result.status)
          else await useAgentHostStatusStore.getState().refresh()
          if (!current()) return
          if (!result.success) {
            if (!result.error || result.error !== result.status.detail)
              throw Error(result.error ?? '操作失败')
            return
          }
          if (kind === 'pair') {
            setSetupCode('')
            setPairing(false)
            setPaired(result.status.agentId)
          }
          if (kind === 'enable') setPairing(true)
          if (kind === 'disable' || kind === 'reset') {
            setPaired(undefined)
            setPairing(false)
            setSetupCode('')
          }
          return done?.(result.status)
        } catch (e) {
          const text = e instanceof Error ? e.message : String(e)
          throw Error(text.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
        } finally {
          if (current()) setOperation(null)
        }
      },
      kind === 'disable',
    )
  const confirmInterruption = (kind: 'disable' | 'restart') =>
    prompt === kind && (
      <div className="st-actions" role="alertdialog" ref={reveal}>
        {kind === 'disable'
          ? '停止托管会中断这台电脑上的远程任务和终端，保留配对关系。确认停止？'
          : '重启 Agent 会中断正在运行的远程任务和终端。确认重启？'}
        <button onClick={() => show(null, true)}>取消</button>
        <button onClick={() => void run(kind, kind === 'disable' ? api.disable : api.restart)}>
          {kind === 'disable' ? '确认停止' : '确认重启'}
        </button>
      </div>
    )
  if (!status)
    return (
      <div className="st-surface">
        <p role="status">正在检查本机托管状态…</p>
        <button
          disabled={action.busy}
          onClick={() =>
            void action.run('host', async () => {
              await useAgentHostStatusStore.getState().refresh()
              if (!useAgentHostStatusStore.getState().status) throw Error('托管状态读取失败')
            })
          }
        >
          重试
        </button>
        {feedback('host')}
      </div>
    )
  if (!status.supported) return <p>当前系统暂不支持 Studio 托管。外部 Agent 请在原安装环境管理。</p>
  const canPair = status.enabled && !['installing', 'conflict', 'failed'].includes(status.phase)

  return (
    <div className="rd-agent st-surface cc-agent-settings">
      <div className="rd-row">
        <strong className="rd-grow">允许远程访问本机</strong>
        <span role="status" className={status.phase === 'waiting' ? 'rd-wait' : ''}>
          {PHASE_LABEL[status.phase]}
        </span>
        <Toggle
          aria-label="允许电脑或手机远程使用这台电脑"
          checked={status.enabled}
          disabled={status.enabled ? busy === 'disable' : busy !== null}
          onChange={(next) => show(next ? 'enable' : 'disable', !next)}
        />
      </div>
      {status.enabled && confirmInterruption('disable')}
      {status.phase === 'conflict' && (
        <p>外部 Agent 由原安装环境管理，Studio 不会接管它的启动或配对。</p>
      )}
      {status.detail && !prompt && (fault ? !action.failure : !feedback('host')) && (
        <p>{status.detail}</p>
      )}
      <p>输入另一台 Studio 或手机生成的码。退出 Studio 停止托管。</p>
      {claudeSdk && claudeSdk.health !== 'healthy' && (
        <div className="rd-sdk-notice" role="status">
          <div className="rd-sdk-notice-body">
            <strong>远程使用 Claude 需补充 1 MB 组件</strong>
            <span>
              不影响远程文件浏览和终端；补充下载约 1 MB 连接组件后即可在远程任务中使用 Claude。
            </span>
          </div>
          <button
            type="button"
            className="settings-secondary-btn"
            disabled={claudeBusy || action.busy}
            onClick={() =>
              void action.run('host', async () => {
                const result = await installClaudeSdk(claudeSdk.health === 'damaged')
                if (!result?.success) throw Error(result?.error ?? '补充下载失败，请重试')
                return status.enabled
                  ? '已补充下载 Claude 连接组件。请在下方「管理 Agent」中重启 Agent 后生效。'
                  : '已补充下载 Claude 连接组件，开启远程访问后将自动启用远程 Claude。'
              })
            }
          >
            {claudeBusy
              ? claudeSdk.progress?.percent != null
                ? `下载中 ${claudeSdk.progress.percent}%`
                : '下载中…'
              : '补充下载 (1MB)'}
          </button>
        </div>
      )}
      <div className="rd-row">
        {canPair && (
          <button
            type="button"
            className="settings-secondary-btn"
            aria-expanded={pairing}
            disabled={action.busy}
            onClick={() => {
              show(null)
              setPaired(undefined)
              setPairing(!pairing)
              setSetupCode('')
            }}
          >
            {pairing ? '收起' : '输入配对码'}
          </button>
        )}
        {status.enabled && ['waiting', 'conflict', 'failed'].includes(status.phase) && (
          <button
            className="settings-secondary-btn"
            disabled={busy !== null}
            onClick={() => show('restart')}
          >
            重试
          </button>
        )}
      </div>
      {status.enabled && confirmInterruption('restart')}
      {confirming && !status.enabled && (
        <div className="cc-host-row" role="alertdialog" ref={reveal} aria-label="确认开启远程访问">
          <div className="settings-label">
            <span>开启前请确认</span>
            <span className="settings-description">
              配对后的设备可以在这台电脑上运行 AI 任务、读写文件和使用终端。Studio 会从 npm 下载
              CCLink Agent 并自动更新到最新版；Agent 会把脱敏后的警告和错误日志上传到 CCLink。
            </span>
          </div>
          <div className="settings-input-group">
            <button className="settings-secondary-btn" onClick={() => show(null)}>
              取消
            </button>
            <button
              className="settings-secondary-btn"
              onClick={() => {
                show(null)
                void run('enable', api.enable)
              }}
            >
              开启
            </button>
          </div>
        </div>
      )}

      {canPair && pairing && (
        <form
          className="cc-host-row"
          onSubmit={(event) => {
            event.preventDefault()
            void run('pair', () => api.pair(setupCode.trim()))
          }}
        >
          <div className="settings-label">
            <span>{status.phase === 'unpaired' ? '配对电脑或手机' : '再配对一台设备'}</span>
            <span className="settings-description">
              在另一台 Studio 的「添加 CCLink 主机」或手机 CCLink App
              中生成配对码，粘贴完整内容。仅使用可信来源的码，确认后发码账号的已授权设备可读写文件、运行
              AI 任务和使用终端。
            </span>
          </div>
          <div className="settings-input-group">
            <input
              className="settings-input settings-input-wide"
              size={24}
              data-studio-credential=""
              aria-label="配对码"
              placeholder="CC-XXXX@环境名"
              autoComplete="off"
              spellCheck={false}
              value={setupCode}
              maxLength={132}
              disabled={busy !== null}
              onChange={(event) => {
                show(null)
                setSetupCode(event.target.value)
              }}
            />
            <button
              type="submit"
              className="settings-secondary-btn"
              style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              disabled={busy !== null || !setupCode.trim()}
            >
              {busy === 'pair' ? '正在配对…' : '确认配对并授权'}
            </button>
          </div>
        </form>
      )}

      {(status.enabled || status.version) && (
        <details>
          <summary>管理 Agent</summary>
          {status.enabled && status.phase !== 'conflict' && (
            <div className="cc-host-row">
              <div className="settings-label">
                <span>CCLink Agent {status.version ?? ''}</span>
                <span className="settings-description">
                  {status.pendingVersion
                    ? `${status.pendingVersion} 已下载，会在没有远程任务时自动切换。`
                    : status.updateError
                      ? `更新检查：${status.updateError}`
                      : status.lastCheckedAt
                        ? `已是最新，${new Date(status.lastCheckedAt).toLocaleString()} 检查。`
                        : '自动跟随最新版本。'}
                </span>
              </div>
              <div className="settings-input-group">
                <button
                  className="settings-secondary-btn"
                  disabled={busy !== null}
                  onClick={() =>
                    void run('update', api.checkForUpdate, (next) =>
                      next.pendingVersion ? `已下载 ${next.pendingVersion}。` : '没有更新的版本。',
                    )
                  }
                >
                  {busy === 'update' ? '正在检查…' : '检查更新'}
                </button>
                <button
                  className="settings-secondary-btn"
                  disabled={busy !== null}
                  title="会中断正在运行的远程任务和终端"
                  onClick={() => show('restart')}
                >
                  {busy === 'restart'
                    ? '正在重启…'
                    : status.pendingVersion
                      ? '立即切换'
                      : ['waiting', 'conflict', 'failed'].includes(status.phase)
                        ? '重试'
                        : '重启 Agent'}
                </button>
              </div>
            </div>
          )}
          <div className="cc-host-row">
            <div className="settings-label">
              <span>本机配对</span>
              <span className="settings-description">
                {status.agentId
                  ? `本机 Agent ID ${idSuffix(status.agentId)}，在 CCLink 主机列表中显示为「这台电脑」。`
                  : '尚未读到本机 Agent ID。'}
              </span>
            </div>
            <div className="settings-input-group">
              <button
                className="settings-secondary-btn"
                disabled={busy !== null || resetting || status.phase === 'conflict'}
                onClick={() => {
                  setResetUnderstood(false)
                  show('reset')
                }}
              >
                重置本机配对…
              </button>
            </div>
          </div>
          {resetting && status.phase !== 'conflict' && (
            <div
              className="cc-host-row"
              role="alertdialog"
              ref={reveal}
              aria-label="确认重置本机配对"
            >
              <div className="settings-label">
                <span>重置后无法恢复</span>
                <span className="settings-description">
                  将清除这台电脑上 CCLink Agent
                  的身份、全部配对和会话，所有已配对的电脑和手机都将无法再访问这台电脑，需要重新输入配对码。旧的主机记录不会因此删除，可在上方
                  CCLink 主机列表中点「移除」。
                </span>
                <label className="settings-description">
                  <input
                    type="checkbox"
                    checked={resetUnderstood}
                    onChange={(event) => setResetUnderstood(event.target.checked)}
                  />{' '}
                  我已了解，所有设备都需要重新配对
                </label>
              </div>
              <div className="settings-input-group">
                <button
                  className="settings-secondary-btn"
                  disabled={busy === 'reset'}
                  onClick={() => show(null)}
                >
                  取消
                </button>
                <button
                  className="settings-secondary-btn st-danger-confirm"
                  disabled={!resetUnderstood || busy !== null}
                  onClick={() =>
                    void run('reset', api.resetPairing, () => {
                      return '已重置本机配对。开启远程访问后可用新码重新配对。'
                    })
                  }
                >
                  {busy === 'reset' ? '正在重置…' : '确认重置'}
                </button>
              </div>
            </div>
          )}
        </details>
      )}
      {(fault && !action.failure ? null : feedback('host')) ??
        (!fault &&
          !action.busy &&
          !prompt &&
          paired !== undefined &&
          (paired === null || paired === status.agentId) &&
          status.phase === 'online' && (
            <p role="status" className="st-feedback" ref={reveal}>
              已配对。请回到发码设备，刷新已配对设备列表。
            </p>
          ))}
    </div>
  )
}
