import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { providerNames } from '@shared/model-connections'
import { isOpenCode } from '@shared/agent-runtime'
import { handoffKinds, handoffLabels, type HandoffKind } from '@shared/agent-handoff'
import type { AppSettings } from '@shared/ipc/settings'
import {
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconGlobe,
  IconLock,
  IconMonitor,
  IconPlus,
  IconRefresh,
  IconTool,
} from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useOpenCode } from '../../components/settings/opencode-settings'
import { useAppPageStore } from '../../stores/app-page-store'
import { useAgentStore } from '../../stores/agent-store'
import {
  canHandoff,
  changeHandoff,
  nextTargets,
  scheduleHandoff,
  switchAgent,
} from '../agent-conversations/handoff'
import { ModelConnectionPicker } from './model-connection-picker'
import { RemoteReview } from './RemoteReview'
import './handoff.css'

const titles = {
  main: '算力位',
  sort: '算力位',
  rules: '交接规则',
  api: 'Studio Key 授权',
  host: 'CodexHost · 图文接力',
  review: '借用远端 Codex · 文字评审',
  connection: '用其他连接新建会话',
  details: '额度与设置',
}
type Page = keyof typeof titles

export function HandoffMenu({
  id,
  settings,
  close,
  children,
}: {
  id: string
  settings: AppSettings
  close: () => void
  children: ReactNode
}) {
  const c = useAgentStore((s) => s.conversations[id])
  const [page, setPage] = useState<Page>('main')
  const [request, setRequest] = useState<{ runId: string; targets: HandoffKind[] }>()
  const [drag, setDrag] = useState<HandoffKind>()
  const root = useRef<HTMLDivElement>(null)
  const { status, error } = useOpenCode()
  const runId = c?.activeRunId
  const pendingSwitch = request && request.runId === runId ? request.targets : undefined
  const view = pendingSwitch ? 'schedule' : page
  const back = () => {
    setRequest(undefined)
    setDrag(undefined)
    setPage('main')
  }
  useEscapeDismiss(view !== 'main', back)
  useLayoutEffect(() => {
    setRequest(undefined)
  }, [runId])
  useLayoutEffect(() => {
    const menu = root.current
    if (!menu) return
    menu.querySelector<HTMLElement>('.handoff-body')?.scrollTo?.(0, 0)
    menu
      .querySelector<HTMLButtonElement>('header button:not(:disabled)')
      ?.focus({ preventScroll: true })
  }, [view])
  if (!c) return null
  const grant = c.handoff?.remote
  const current =
    grant?.active || c.remoteReview?.automatic
      ? 'codexhost'
      : isOpenCode(c.runtimeBinding)
        ? 'opencode'
        : c.runtimeBinding?.kind
  const selection =
    c.runtimeBinding && 'selection' in c.runtimeBinding ? c.runtimeBinding.selection : undefined
  const pinned = selection ? providerNames[selection.provider] + ' · ' + selection.model : undefined
  const ready = status?.version && status.configured && status.model
  const openSettings = () => {
    close()
    useAppPageStore.getState().openSettings('connections:opencode')
  }
  const remoteAllowed = canHandoff(c, 'codexhost')
  const order: readonly HandoffKind[] = (c.handoffOrder ?? handoffKinds).filter((kind) =>
    canHandoff(c, kind),
  )
  const api = {
    provider: settings.provider,
    modelName: settings.modelName,
    apiBaseUrl: settings.apiBaseUrl,
  }
  const approved = c.handoff?.api
  const allowed =
    !!approved &&
    approved.provider === api.provider &&
    approved.modelName === api.modelName &&
    approved.apiBaseUrl === api.apiBaseUrl
  const localTargets = nextTargets(c).filter(
    (kind) => kind !== 'codexhost' && (kind !== 'claude-code' || allowed),
  )
  const lockReason = c.remoteReview
    ? '远端任务待回读'
    : c.handoff?.switching
      ? '正在交接'
      : c.contextCompaction.status === 'compacting'
        ? '正在压缩上下文'
        : c.runStatus === 'cancelling'
          ? '正在停止当前任务'
          : ''
  const locked = !!lockReason
  const blocked = locked || !!runId || !!c.queuedMessages?.length
  const sorting = view === 'sort'
  const glm = api.provider === 'glm' && !(current === 'claude-code' && pinned)
  const names = { ...handoffLabels, codex: 'Codex', 'claude-code': glm ? 'GLM' : 'Claude' }
  const hostState = c.remoteReview?.automatic
    ? '待回读'
    : grant?.active?.blocked === 'quota'
      ? '额度耗尽'
      : grant?.active?.blocked
        ? '待核实'
        : undefined
  const info: Record<HandoffKind, string> = {
    codex: 'ChatGPT 登录',
    'claude-local': '我的登录',
    'claude-code':
      current === 'claude-code' && pinned
        ? pinned
        : glm
          ? api.modelName + ' · 按量计费'
          : 'Studio Key · 按量计费',
    codexhost: c.remoteReview?.automatic
      ? c.remoteReview.name
      : (grant?.machine.name ?? '图文接力'),
    opencode:
      current === 'opencode' && pinned
        ? pinned
        : error
          ? '读取失败'
          : !status
            ? '检查中…'
            : !status.version
              ? '未安装'
              : !status.configured
                ? '未关联密钥'
                : !status.model
                  ? '未选模型'
                  : [status.account, status.model].filter(Boolean).join(' · '),
  }
  function move(kind: HandoffKind, to: number) {
    const from = order.indexOf(kind)
    if (locked || from < 0 || to < 0 || to >= order.length || from === to) return
    const changed = [...order]
    changed.splice(to, 0, ...changed.splice(from, 1))
    useAgentStore.getState().updateHandoff(id, { handoffOrder: changed })
  }
  function pick(targets: HandoffKind[]) {
    if (locked || !targets.length) return
    if (runId) {
      setPage('main')
      setRequest({ runId, targets })
      return
    }
    void switchAgent(id, targets)
    close()
  }
  function choose(kind: HandoffKind) {
    if (kind === 'codexhost') setPage('host')
    else if (kind === 'claude-code' && (!allowed || current === kind)) setPage('api')
    else if (kind === 'opencode' && !ready) openSettings()
    else pick([kind])
  }
  function slot(kind: HandoffKind, n: number) {
    const active = current === kind
    const paid = kind === 'claude-code'
    const remote = kind === 'codexhost'
    const manual = kind === 'opencode'
    const label =
      kind === 'codex'
        ? 'Codex（默认）'
        : kind === 'claude-local'
          ? '本机 Claude（我的登录）'
          : paid && !glm
            ? 'Claude（Studio Key）'
            : names[kind]
    const badge =
      remote && hostState
        ? hostState
        : active
          ? '当前'
          : remote
            ? grant
              ? '已授权'
              : '选主机'
            : paid
              ? allowed
                ? '已允许'
                : '需授权'
              : manual && !ready
                ? '去设置'
                : ''
    const manageApi = paid && allowed && !active
    const disabled = locked || (active && !remote && !paid)
    const lead = active ? (
      <IconCheck size={14} />
    ) : remote ? (
      <IconGlobe size={13} />
    ) : paid ? (
      <IconLock size={13} />
    ) : manual ? (
      <IconTool size={13} />
    ) : null
    const text = (
      <>
        <strong>{names[kind]}</strong>
        <em>{info[kind]}</em>
      </>
    )
    if (sorting || view === 'rules')
      return (
        <div
          key={kind}
          className={
            'handoff-row handoff-sort' +
            (active ? ' active' : '') +
            (drag === kind ? ' dragging' : '')
          }
          draggable={!locked}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move'
            setDrag(kind)
          }}
          onDragOver={(e) => {
            if (drag) e.preventDefault()
          }}
          onDragEnd={() => setDrag(undefined)}
          onDrop={(e) => {
            e.preventDefault()
            if (drag) move(drag, n)
            setDrag(undefined)
          }}
        >
          <i>{n + 1}</i>
          {text}
          {view === 'rules' && (
            <small>
              {active
                ? '当前'
                : n < order.findIndex((item) => item === current)
                  ? '已跳过'
                  : (paid && !allowed) || (remote && !grant)
                    ? '需授权'
                    : ''}
            </small>
          )}
          <button
            aria-label={'上移 ' + names[kind]}
            disabled={locked || n === 0}
            onClick={() => move(kind, n - 1)}
          >
            <IconChevronDown size={14} />
          </button>
          <button
            aria-label={'下移 ' + names[kind]}
            disabled={locked || n === order.length - 1}
            onClick={() => move(kind, n + 1)}
          >
            <IconChevronDown size={14} />
          </button>
        </div>
      )
    return (
      <div className="handoff-row" key={kind}>
        <button
          className={active ? 'selected' : ''}
          disabled={disabled}
          aria-current={active || undefined}
          title={manual && error ? error : label + ' · ' + info[kind]}
          aria-label={[label, info[kind], badge].filter(Boolean).join(' · ')}
          onClick={() => choose(kind)}
        >
          <i>{lead}</i>
          {text}
          {badge && (
            <small
              className={
                (hostState && remote) ||
                (paid && !allowed && !active) ||
                (manual && !ready && !active)
                  ? 'warning'
                  : ''
              }
            >
              {badge}
            </small>
          )}
          {(remote || (paid && !manageApi) || (manual && !ready && !active)) && (
            <IconChevronRight size={13} />
          )}
        </button>
        {manageApi && (
          <button
            className="handoff-icon"
            aria-label="管理 API 授权"
            disabled={locked}
            onClick={() => setPage('api')}
          >
            <IconChevronRight size={14} />
          </button>
        )}
        {manual && (ready || active) && (
          <button className="handoff-icon" aria-label="OpenCode 设置" onClick={openSettings}>
            <IconTool size={14} />
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="handoff" ref={root}>
      <header>
        {view !== 'main' && !sorting && (
          <button aria-label="返回算力位" className="handoff-icon" onClick={back}>
            <IconArrowLeft size={15} />
          </button>
        )}
        <strong>{pendingSwitch ? '交给 ' + handoffLabels[pendingSwitch[0]] : titles[page]}</strong>
        {(view === 'main' || sorting) && (
          <>
            <small>仅当前会话</small>
            <button
              className="handoff-order"
              disabled={!sorting && locked}
              onClick={() => {
                setDrag(undefined)
                setPage(sorting ? 'main' : 'sort')
              }}
            >
              {sorting ? <IconCheck size={13} /> : <span aria-hidden>⇅</span>}
              {sorting ? '完成' : '排序'}
            </button>
          </>
        )}
      </header>
      <div className="handoff-body">
        {lockReason && (
          <div role="status" className="handoff-note">
            {lockReason}
          </div>
        )}
        {pendingSwitch && (
          <div className="handoff-review">
            <button
              disabled={locked}
              onClick={() => {
                void scheduleHandoff(id, pendingSwitch, false)
                close()
              }}
            >
              本轮结束后换
            </button>
            <button
              disabled={locked}
              onClick={() => {
                void scheduleHandoff(id, pendingSwitch, true)
                close()
              }}
            >
              停止并交接
            </button>
            <button onClick={back}>取消</button>
          </div>
        )}
        {view === 'rules' && (
          <label className="handoff-toggle">
            额度耗尽后按顺序自动接手
            <input
              type="checkbox"
              disabled={locked}
              checked={!!c.handoff?.auto}
              onChange={(e) => changeHandoff(id, { auto: e.target.checked })}
            />
          </label>
        )}
        {sorting && <div className="handoff-note">拖动或点箭头排序，从当前项向下接手。</div>}
        {(view === 'main' || sorting || view === 'rules') && <section>{order.map(slot)}</section>}
        {view === 'rules' && (
          <div className="handoff-note">
            只向下查找，到末尾停止。OpenCode 仅支持手动切换。执行过工具时需手动核对。
            <p>
              本机交接包含首条需求、历史摘录、近期对话和待办，长消息会截断。仅本机 Codex
              和已授权图文的 CodexHost 之间可带入已保存的历史图片，其他附件需重新添加。
            </p>
            主机授权随会话保存，API 计费授权重开后关闭。
          </div>
        )}
        {view === 'main' && (
          <>
            <section>
              {canHandoff(c, 'opencode') && slot('opencode', -1)}
              {c.handoff?.pending ? (
                <button onClick={() => changeHandoff(id, { pending: undefined })}>
                  取消预定交接
                </button>
              ) : (
                <button
                  disabled={locked || !localTargets.length}
                  onClick={() => pick(localTargets)}
                >
                  <i>
                    <IconRefresh size={13} />
                  </i>
                  下一个本机算力位
                  <small>
                    {localTargets.length ? '→ ' + handoffLabels[localTargets[0]] : '暂无可用项'}
                  </small>
                </button>
              )}
            </section>
            {remoteAllowed &&
              (c.remoteReview ? (
                <RemoteReview c={c} disabled={blocked} close={close} />
              ) : (
                !grant?.active && (
                  <section>
                    <div className="handoff-caption">其他操作</div>
                    <button disabled={blocked} onClick={() => setPage('connection')}>
                      <i>
                        <IconPlus size={14} />
                      </i>
                      用其他连接新建会话
                      <IconChevronRight size={13} />
                    </button>
                    <button disabled={blocked} onClick={() => setPage('review')}>
                      <i>
                        <IconMonitor size={14} />
                      </i>
                      借用远端 Codex<em>文字问答与评审</em>
                      <IconChevronRight size={13} />
                    </button>
                  </section>
                )
              ))}
            <footer>
              {!c.hubSource && (
                <button onClick={() => setPage('rules')}>
                  自动接手<small>{c.handoff?.auto ? '已开启' : '已关闭'}</small>
                  <IconChevronRight size={13} />
                </button>
              )}
              <button onClick={() => setPage('details')}>
                额度与设置
                <IconChevronRight size={13} />
              </button>
            </footer>
          </>
        )}
        {view === 'api' && (
          <ApiPermission
            key={JSON.stringify(api)}
            settings={settings}
            allowed={allowed}
            locked={locked}
            active={current === 'claude-code'}
            onAllow={(useNow) => {
              changeHandoff(id, { api })
              if (useNow) pick(['claude-code'])
              else back()
            }}
            onRevoke={() => {
              changeHandoff(id, { api: undefined })
              back()
            }}
          />
        )}
        {remoteAllowed && (view === 'host' || view === 'review') && (
          <RemoteReview c={c} disabled={blocked} close={close} automatic={view === 'host'} />
        )}
        {view === 'connection' && (
          <ModelConnectionPicker
            binding={c.runtimeBinding}
            disabled={blocked}
            installed={!!status?.version}
            close={close}
          />
        )}
        {view === 'details' && <div className="handoff-details">{children}</div>}
      </div>
    </div>
  )
}

function ApiPermission({
  settings,
  allowed,
  locked,
  active,
  onAllow,
  onRevoke,
}: {
  settings: AppSettings
  allowed: boolean
  locked: boolean
  active: boolean
  onAllow: (useNow: boolean) => void
  onRevoke: () => void
}) {
  const [checked, setChecked] = useState(false)
  return (
    <div className="handoff-review">
      <div className="handoff-key">
        <span>模型与来源</span>
        <strong>
          {settings.provider} · {settings.modelName}
        </strong>
      </div>
      <span>仅此会话有效，重开 Studio 或更换 API 后需要重新允许。自动接手也可使用此连接。</span>
      {!allowed && (
        <label>
          <input
            type="checkbox"
            checked={checked}
            disabled={locked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          允许使用当前 API（可能计费）
        </label>
      )}
      <div className="handoff-actions">
        {allowed ? (
          <button disabled={locked} onClick={onRevoke}>
            撤销本次允许
          </button>
        ) : (
          <button disabled={locked || !checked} onClick={() => onAllow(false)}>
            仅允许
          </button>
        )}
        {!active && (
          <button
            className="selected"
            disabled={locked || (!allowed && !checked)}
            onClick={() => onAllow(true)}
          >
            {allowed ? '切换至此算力位' : '允许并切换'}
          </button>
        )}
      </div>
    </div>
  )
}
