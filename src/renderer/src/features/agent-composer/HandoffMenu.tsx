import { providerNames } from '@shared/model-connections'
import { isOpenCode } from '@shared/agent-runtime'
import { useAppPageStore } from '../../stores/app-page-store'
import { useOpenCode } from '../../components/settings/opencode-settings'
import { ModelConnectionPicker } from './model-connection-picker'
import { RemoteReview } from './RemoteReview'
import { useState } from 'react'
import { handoffKinds, handoffLabels, type HandoffKind } from '@shared/agent-handoff'
import type { AppSettings } from '@shared/ipc/settings'
import { useAgentStore } from '../../stores/agent-store'
import {
  changeHandoff,
  nextTargets,
  scheduleHandoff,
  switchAgent,
} from '../agent-conversations/handoff'
import './handoff.css'

export function HandoffMenu({
  id,
  settings,
  close,
  quota,
}: {
  id: string
  settings: AppSettings
  close: () => void
  quota?: string
}) {
  const c = useAgentStore((s) => s.conversations[id])
  const [request, setRequest] = useState<HandoffKind[]>()
  const [remoteOpen, setRemoteOpen] = useState(false)
  const { status } = useOpenCode()
  if (!c) return null
  const usingOpenCode = isOpenCode(c.runtimeBinding) && !c.handoff?.remote?.active
  const selection =
    c.runtimeBinding && 'selection' in c.runtimeBinding ? c.runtimeBinding.selection : undefined
  const pinned = selection ? providerNames[selection.provider] + ' · ' + selection.model : undefined
  const ready = status?.version && status.configured && status.model
  const settingsPage = () => {
    close()
    useAppPageStore.getState().openSettings('connections:opencode')
  }
  const localTargets = nextTargets(c).filter((kind) => kind !== 'codexhost')
  const order = c.handoffOrder ?? handoffKinds
  const api = {
    provider: settings.provider,
    modelName: settings.modelName,
    apiBaseUrl: settings.apiBaseUrl,
  }
  const allowed =
    !!c.handoff?.api &&
    c.handoff.api.provider === api.provider &&
    c.handoff.api.modelName === api.modelName &&
    c.handoff.api.apiBaseUrl === api.apiBaseUrl
  const busy = !!c.activeRunId
  const locked =
    !!c.remoteReview ||
    c.handoff?.switching ||
    c.contextCompaction.status === 'compacting' ||
    c.runStatus === 'cancelling'
  function move(n: number, d: number) {
    const changed = [...order]
    changed.splice(n + d, 0, ...changed.splice(n, 1))
    useAgentStore.getState().updateHandoff(id, { handoffOrder: changed })
  }
  function pick(targets: HandoffKind[]) {
    if (busy) {
      setRequest(targets)
      return
    }
    void switchAgent(id, targets)
    close()
  }
  return (
    <div className="handoff">
      <div className="agent-composer-menu-title">算力位顺序 · 仅此会话</div>
      {order.map((kind, n) => {
        const active =
          c.handoff?.remote?.active || c.remoteReview?.automatic
            ? kind === 'codexhost'
            : kind === c.runtimeBinding?.kind
        const paid = kind === 'claude-code'
        const remote = kind === 'codexhost'
        const title = remote
          ? 'CodexHost'
          : paid
            ? api.provider === 'glm' && !(active && pinned)
              ? 'GLM · ' + api.modelName
              : 'Claude（Studio Key）'
            : kind === 'codex'
              ? 'Codex（默认）'
              : '本机 Claude（我的登录）'
        return (
          <div key={kind}>
            <div className="handoff-row">
              <button
                className={active ? 'selected' : ''}
                disabled={(active && !remote) || locked || (paid && !allowed)}
                onClick={() => (remote ? setRemoteOpen(!remoteOpen) : pick([kind]))}
                title={paid && !allowed ? '请先允许使用当前 API' : title}
              >
                <span>
                  <strong>
                    {n + 1}　{title}
                    {active ? ' · 当前' : ''}
                  </strong>
                  <em>
                    {remote
                      ? c.remoteReview?.automatic
                        ? c.remoteReview.name + ' · 待回读'
                        : c.handoff?.remote
                          ? c.handoff.remote.machine.name +
                            (c.handoff.remote.active?.blocked === 'quota'
                              ? ' · 额度耗尽'
                              : c.handoff.remote.active?.blocked
                                ? ' · 待核实'
                                : ' · 已授权本会话')
                          : '图文接力 · 点击选择主机'
                      : paid
                        ? 'Studio API · ' +
                          (active && pinned ? pinned : api.provider + ' · ' + api.modelName)
                        : kind === 'codex'
                          ? 'ChatGPT ' + (quota ?? '登录')
                          : '本机登录'}
                  </em>
                </span>
              </button>
              <button
                aria-label={'上移 ' + title}
                disabled={n === 0 || locked}
                onClick={() => move(n, -1)}
              >
                ↑
              </button>
              <button
                aria-label={'下移 ' + title}
                disabled={n === order.length - 1 || locked}
                onClick={() => move(n, 1)}
              >
                ↓
              </button>
            </div>
            {remote && remoteOpen && !c.remoteReview && (
              <RemoteReview
                c={c}
                disabled={!!(locked || busy || c.queuedMessages?.length)}
                close={close}
                automatic
              />
            )}
          </div>
        )
      })}
      <div className="handoff-row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
        <button
          className={usingOpenCode ? 'selected' : ''}
          disabled={locked || usingOpenCode}
          onClick={() => (ready ? pick(['opencode']) : settingsPage())}
        >
          <span>
            <strong>本机 OpenCode{usingOpenCode ? ' · 当前' : ''}</strong>
            <em>
              {usingOpenCode && pinned
                ? pinned
                : !status?.version
                  ? '安装并关联密钥'
                  : !status.configured
                    ? '关联密钥并选择默认连接'
                    : !status.model
                      ? '请选择模型'
                      : [status.account, status.model, '手动切换'].filter(Boolean).join(' · ')}
            </em>
          </span>
        </button>
        <button onClick={settingsPage}>设置 ↗</button>
      </div>
      {!c.remoteReview && !c.handoff?.remote?.active && (
        <ModelConnectionPicker
          binding={c.runtimeBinding}
          disabled={!!(locked || busy || c.queuedMessages?.length)}
          installed={!!status?.version}
          close={close}
        />
      )}
      <label>
        <input
          type="checkbox"
          disabled={locked}
          checked={!!c.handoff?.auto}
          onChange={(e) => changeHandoff(id, { auto: e.target.checked })}
        />
        额度耗尽后按顺序自动接手
      </label>
      <label>
        <input
          type="checkbox"
          disabled={locked}
          checked={allowed}
          onChange={(e) => changeHandoff(id, { api: e.target.checked ? api : undefined })}
        />
        允许使用当前 API（仅 Studio Key，可能计费）
      </label>
      <div className="agent-runtime-note">
        本机交接包含首条需求、历史摘录、近期对话和待办，长消息会截断。本机 Codex 和已授权图文的
        CodexHost
        之间手动或自动切换均可带入已保存的历史图片，其他附件需重新添加。只按顺序向下查找，执行过工具时需手动核对。CodexHost
        接手后持续使用同一远端会话。主机授权随会话保存，API 计费授权重开后关闭。
      </div>
      {request && busy ? (
        <div>
          <strong>交给 {handoffLabels[request[0]]}</strong>
          <button
            onClick={() => {
              void scheduleHandoff(id, request, false)
              close()
            }}
          >
            本轮结束后换
          </button>
          <button
            onClick={() => {
              void scheduleHandoff(id, request, true)
              close()
            }}
          >
            停止并交接
          </button>
          <button onClick={() => setRequest(undefined)}>取消</button>
        </div>
      ) : c.handoff?.pending ? (
        <button onClick={() => changeHandoff(id, { pending: undefined })}>取消预定交接</button>
      ) : (
        <button disabled={locked || !localTargets.length} onClick={() => pick(localTargets)}>
          {locked ? '请等待当前操作结束' : '换下一个本机算力位 →'}
        </button>
      )}
      {(!c.handoff?.remote?.active || c.remoteReview) && (
        <RemoteReview
          c={c}
          disabled={!!(locked || busy || c.queuedMessages?.length)}
          close={close}
        />
      )}
    </div>
  )
}
