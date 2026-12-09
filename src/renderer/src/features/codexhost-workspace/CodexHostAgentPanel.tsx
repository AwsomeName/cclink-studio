import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  type CodexHostInteractionView,
  type CodexHostLinkState,
  type CodexHostSessionHarness,
  type CodexHostTurnView,
} from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { ConversationMarkdown } from '../../components/common/ConversationMarkdown'
import { CodexHostConnectionDialog } from '../../components/settings/compute-slots/CodexHostConnectionDialog'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { startCodexHostSessionSync, useCodexHostSessionStore } from './codexhost-session-store'

/**
 * Right-hand panel of a CodexHost remote workspace (ADR 0045). Sessions are projected by the
 * main process (CodexHostSessionService); they never enter the local agent store, and this
 * panel never starts the CCLink remote controller.
 */

const LINK_TEXT: Record<CodexHostLinkState, string> = {
  idle: '未连接',
  connecting: '连接中',
  online: '已连接',
  reconnecting: '重连中',
  offline: '离线',
  'auth-failed': '令牌失效',
}

const TURN_TEXT: Record<CodexHostTurnView['state'], string> = {
  running: '执行中',
  'waiting-question': '待回答',
  'waiting-approval': '待审批',
  stopping: '正在停止',
  completed: '已完成',
  interrupted: '已中断',
  failed: '执行失败',
  unknown: '结果未知',
}

const INTERRUPT_TEXT = {
  stopped: '已中断（手动停止）',
  denied: '已中断（拒绝审批终止本轮）',
  'host-restart': '已中断（CodexHost 重启）',
} as const

const ITEM_STATUS_TEXT: Record<string, string> = {
  inProgress: '执行中',
  completed: '完成',
  failed: '失败',
  declined: '已拒绝',
  cancelled: '已取消',
  interrupted: '已中断',
}
const itemStatus = (status: string): string => ITEM_STATUS_TEXT[status] ?? status

const ACTIVE_STATES = new Set(['running', 'waiting-question', 'waiting-approval', 'stopping'])

function useWorkspaceEntry(workspaceRef: RemoteWorkspaceRef) {
  const key = workspaceRefKey(workspaceRef)!
  const entry = useCodexHostSessionStore((state) => state.workspaces[key])
  const link = useCodexHostSessionStore((state) => state.links[workspaceRef.endpointId])
  useEffect(() => {
    startCodexHostSessionSync()
    void useCodexHostSessionStore.getState().loadWorkspace(workspaceRef)
  }, [workspaceRef])
  return { entry, link: link ?? entry?.data?.link ?? 'idle' }
}

export function CodexHostAgentPanel({
  workspaceRef,
}: {
  workspaceRef: RemoteWorkspaceRef
}): React.ReactElement {
  const { entry, link } = useWorkspaceEntry(workspaceRef)
  const sessionId = entry?.selectedSessionId ?? null
  const view = useCodexHostSessionStore((state) => (sessionId ? state.views[sessionId] : undefined))
  const notice = useCodexHostSessionStore((state) =>
    sessionId ? state.syncNotices?.[sessionId] : undefined,
  )
  const viewError = useCodexHostSessionStore((state) =>
    sessionId ? state.viewErrors[sessionId] : undefined,
  )
  const [harness, setHarness] = useState<CodexHostSessionHarness>('codex')
  const [probeRevision, setProbeRevision] = useState(0)
  const [claudeReady, setClaudeReady] = useState(false)
  useEffect(() => {
    let active = true
    setClaudeReady(false)
    if (!sessionId && link === 'online') {
      void window.cclinkStudio.codexHostWorkspace
        .listSessions({ ref: workspaceRef, probeClaude: true })
        .then((result) => {
          if (active) setClaudeReady(result.success && result.value.claudeReady === true)
        })
    }
    return () => {
      active = false
    }
  }, [workspaceRef, sessionId, link, probeRevision])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [consent, setConsent] = useState<null | { text: string }>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const machineName = entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost'
  const session = entry?.data?.sessions.find((item) => item.id === sessionId)
  const lastTurn = view?.turns.at(-1)
  const active =
    Boolean(view?.activeTurnId) || (lastTurn ? ACTIVE_STATES.has(lastTurn.state) : false)
  const connected = link === 'online'
  const canSend =
    (sessionId || harness !== 'claude-code' || claudeReady) &&
    connected &&
    !active &&
    !busy &&
    !view?.removed

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [view])

  const send = async (text: string, chatConfirmed = false): Promise<void> => {
    const message = text.trim()
    if (!message) return
    if (!chatConfirmed && !entry?.data?.chatEnabled) {
      setConsent({ text: message })
      return
    }
    setBusy(true)
    setError(null)
    try {
      const api = window.cclinkStudio.codexHostWorkspace
      if (sessionId) {
        const result = await api.sendMessage({ sessionId, text: message })
        if (!result.success) throw new Error(result.error.message)
        await useCodexHostSessionStore.getState().loadSession(sessionId)
      } else {
        const result = await api.createSession({ ref: workspaceRef, harness, text: message })
        if (!result.success) throw new Error(result.error.message)
        const store = useCodexHostSessionStore.getState()
        store.select(workspaceRef, result.value.id)
        await store.loadWorkspace(workspaceRef)
      }
      setDraft('')
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : String(sendError))
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (!sessionId) return
    setError(null)
    const result = await window.cclinkStudio.codexHostWorkspace.interrupt({ sessionId })
    if (!result.success) setError(result.error.message)
    await useCodexHostSessionStore.getState().loadSession(sessionId)
  }

  return (
    <div className="chs-panel" data-codexhost-agent-panel={workspaceRef.endpointId}>
      <header className="chs-header">
        <div className="chs-heading">
          <strong>{session?.title ?? '新会话'}</strong>
          <small>
            {session ? CODEXHOST_HARNESS_LABEL[session.harness] : '选择 AI 后发送第一句话'} ·{' '}
            {machineName}
          </small>
        </div>
        <span className={`chs-link chs-link-${link}`}>{LINK_TEXT[link]}</span>
        <select
          aria-label="切换 CodexHost 会话"
          value={sessionId ?? ''}
          onChange={(event) =>
            useCodexHostSessionStore
              .getState()
              .select(workspaceRef, event.target.value ? event.target.value : null)
          }
        >
          <option value="">＋ 新会话</option>
          {entry?.data?.sessions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      </header>

      <LinkBanner
        key={workspaceRef.endpointId}
        link={link}
        machineId={workspaceRef.endpointId}
        remoteHost={entry?.data?.remoteHost}
        machineName={machineName}
        chatEnabled={entry?.data?.chatEnabled}
      />

      <div className="chs-messages" ref={scroller}>
        {!sessionId && (
          <div className="cclink-panel-state">
            <strong>在 {machineName} 上和 AI 对话</strong>
            <span>
              AI 运行在那台电脑上，可以读写这个项目。写文件和执行命令都需要你审批。这里只显示在
              Studio 里建的会话。
            </span>
          </div>
        )}
        {view?.removed && (
          <div className="cclink-inline-notice error">
            该会话已在 CodexHost 端被删除
            <button
              onClick={async () => {
                const result = await window.cclinkStudio.codexHostWorkspace.forgetRemoved({
                  sessionId: view.session.id,
                })
                if (!result.success) return setError(result.error.message)
                const store = useCodexHostSessionStore.getState()
                store.forgetView(view.session.id)
                if (
                  store.workspaces[workspaceRefKey(workspaceRef)!]?.selectedSessionId ===
                  view.session.id
                )
                  store.select(workspaceRef, null)
                await store.loadWorkspace(workspaceRef)
              }}
            >
              清理 Studio 本地索引
            </button>
          </div>
        )}
        {view?.turns.some((turn) => turn.state === 'unknown') && (
          <div>
            结果未知，请核对项目文件。
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('codexhost-refresh-tree', {
                    detail: workspaceRefKey(workspaceRef),
                  }),
                )
              }
            >
              刷新文件树
            </button>
          </div>
        )}
        {viewError && <div className="cclink-inline-notice error">{viewError}</div>}
        {notice?.closedApproval && (
          <div role="status">{notice.closedApproval} · 远端已结束此审批，无需再次应答。</div>
        )}
        {view?.turns.map((turn) => (
          <TurnBlock key={turn.id} turn={turn} synced={notice?.messageIds} />
        ))}
        {view?.interactions.map((interaction) => (
          <InteractionCard
            key={JSON.stringify([
              view.session.id,
              interaction.requestId,
              interaction.epoch,
              interaction.turnId,
            ])}
            sessionId={view.session.id}
            interaction={interaction}
            disabled={!connected || !entry?.data?.chatEnabled}
          />
        ))}
      </div>

      {error && <div className="chs-error">{error}</div>}
      <form
        className="chs-composer"
        onSubmit={(event) => {
          event.preventDefault()
          void send(draft)
        }}
      >
        <textarea
          aria-label="CodexHost 消息"
          value={draft}
          placeholder={
            connected
              ? active
                ? '本轮执行中，结束后可以继续发送'
                : `让 ${machineName} 上的 AI 做点什么…`
              : `${machineName} 的 CodexHost ${LINK_TEXT[link]}，暂不能发送`
          }
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (canSend) void send(draft)
            }
          }}
        />
        <div className="chs-composer-actions">
          {!sessionId ? (
            <>
              {' '}
              <select
                aria-label="选择 AI"
                value={harness}
                onChange={(event) => setHarness(event.target.value as CodexHostSessionHarness)}
              >
                <option value="codex">Codex（写入需审批）</option>
                <option value="claude-code" disabled={!claudeReady}>
                  Claude Code{claudeReady ? '' : '（远端 CLI 未就绪或无法确认）'}
                </option>
                <option value="antigravity">agy（实验性）</option>
              </select>
              <button
                type="button"
                disabled={!connected}
                onClick={() => setProbeRevision((v) => v + 1)}
              >
                刷新 AI 状态
              </button>
            </>
          ) : (
            <span className="chs-hint">
              {session ? CODEXHOST_HARNESS_LABEL[session.harness] : ''}
            </span>
          )}
          {active ? (
            <button
              type="button"
              disabled={!connected || lastTurn?.state === 'stopping'}
              onClick={() => void stop()}
            >
              停止
            </button>
          ) : (
            <button type="submit" disabled={!canSend || !draft.trim()}>
              发送
            </button>
          )}
        </div>
      </form>

      {consent && (
        <ChatConsentDialog
          machineId={workspaceRef.endpointId}
          machineName={machineName}
          onCancel={() => setConsent(null)}
          onConfirmed={async () => {
            const text = consent.text
            setConsent(null)
            await useCodexHostSessionStore.getState().loadWorkspace(workspaceRef)
            await send(text, true)
          }}
        />
      )}
    </div>
  )
}

function LinkBanner({
  link,
  machineName,
  machineId,
  remoteHost,
  chatEnabled,
}: {
  link: CodexHostLinkState
  machineName: string
  machineId: string
  remoteHost?: string
  chatEnabled?: boolean
}): React.ReactElement | null {
  const [updating, setUpdating] = useState(false)
  if (updating && remoteHost)
    return (
      <CodexHostConnectionDialog
        mode={{
          kind: 'update',
          nodeId: 'codexhost:' + machineId,
          name: machineName,
          host: remoteHost,
        }}
        localCandidate={null}
        onUseLocalImport={() => useAppPageStore.getState().openSettings('remote-devices')}
        onSaved={() => setUpdating(false)}
        onClose={() => setUpdating(false)}
      />
    )
  if (link === 'reconnecting')
    return (
      <div className="chs-banner warn">正在重新连接 {machineName} 的 CodexHost，当前仅只读查看</div>
    )
  if (link === 'offline')
    return <div className="chs-banner">{machineName} 的 CodexHost 已断开连接</div>
  if (link === 'auth-failed')
    return (
      <div className="chs-banner error">
        {machineName} 的登录凭据已失效。{' '}
        <button
          type="button"
          className="chs-link"
          onClick={() =>
            remoteHost
              ? setUpdating(true)
              : useAppPageStore.getState().openSettings('remote-devices')
          }
        >
          更新登录链接
        </button>
      </div>
    )
  if (link === 'online' && chatEnabled === false)
    return (
      <div className="chs-banner">
        当前只能查看文件。发送第一句话时会请你确认开启这台电脑的对话。
      </div>
    )
  return null
}

function TurnBlock({
  turn,
  synced,
}: {
  turn: CodexHostTurnView
  synced?: string[]
}): React.ReactElement {
  const label =
    turn.state === 'interrupted' && turn.interruptReason
      ? INTERRUPT_TEXT[turn.interruptReason]
      : TURN_TEXT[turn.state]
  return (
    <section className="chs-turn" data-turn-state={turn.state}>
      {turn.items.map((item) => {
        switch (item.kind) {
          case 'user':
            return (
              <div key={item.id} className="chs-user">
                {synced?.includes(item.id) && <small>同步追加 · </small>}
                {item.text}
              </div>
            )
          case 'assistant':
            return (
              <div key={item.id} className="chs-assistant">
                <ConversationMarkdown source={item.text} />
              </div>
            )
          case 'command':
            return (
              <details key={item.id} className="chs-tool">
                <summary>
                  <span>执行命令</span>
                  <code>{item.command}</code>
                  <em>
                    {itemStatus(item.status)}
                    {item.exitCode !== undefined ? ` · 退出码 ${item.exitCode}` : ''}
                  </em>
                </summary>
                {item.output && <pre>{item.output}</pre>}
              </details>
            )
          case 'file-change':
            return (
              <div key={item.id} className="chs-tool">
                <span>修改文件</span> <code>{item.paths.join('、') || '（未列出）'}</code>{' '}
                <em>{itemStatus(item.status)}</em>
              </div>
            )
          default:
            return (
              <div key={item.id} className="chs-tool muted">
                {item.label}
              </div>
            )
        }
      })}
      <div className={`chs-turn-state ${turn.state}`}>
        {label}
        {turn.state === 'failed' && turn.error ? `：${turn.error}` : ''}
        {turn.state === 'unknown' && '：本轮已结束，但无法确认结果，请先检查项目文件改动后再继续。'}
      </div>
    </section>
  )
}

export function InteractionCard({
  sessionId,
  interaction,
  disabled,
}: {
  sessionId: string
  interaction: CodexHostInteractionView
  disabled: boolean
}): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const actions = useMemo(
    () =>
      interaction.actions.map((action) => ({
        ...action,
        label: action.stopsTurn
          ? '拒绝并停止本轮'
          : action.effect === 'deny'
            ? '拒绝'
            : action.effect === 'allowOnce'
              ? '仅本次允许'
              : action.label,
      })),
    [interaction],
  )
  const [choices, setChoices] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})
  const answer = async (actionId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.respond({
        sessionId,
        requestId: interaction.requestId,
        epoch: interaction.epoch,
        actionId,
        ...(interaction.questions
          ? {
              answers: Object.fromEntries(
                interaction.questions.map((q) => [
                  q.id,
                  [
                    ...(choices[q.id] ?? []),
                    ...(custom[q.id]?.trim() ? [custom[q.id]!.trim()] : []),
                  ],
                ]),
              ),
            }
          : {}),
      })
      if (!result.success) setError(result.error.message)
      await useCodexHostSessionStore.getState().loadSession(sessionId)
    } catch {
      setError('无法提交，请刷新会话后重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="chs-approval"
      role="group"
      aria-label={interaction.questions ? '待回答' : '待审批'}
    >
      <strong>
        {interaction.questions ? '待回答' : '待审批'} · {interaction.title}
      </strong>
      {interaction.questions &&
        (interaction.questions.length ? (
          <>
            {interaction.questions.map((q) => (
              <fieldset disabled={busy || disabled} key={q.id}>
                <legend>{q.prompt}</legend>
                {q.choices.map((label) => (
                  <label key={label}>
                    <input
                      type={q.multiple ? 'checkbox' : 'radio'}
                      name={interaction.requestId + q.id}
                      checked={choices[q.id]?.includes(label) ?? false}
                      onChange={(event) => {
                        const selected = event.target.checked
                        setChoices((prev) => ({
                          ...prev,
                          [q.id]: q.multiple
                            ? selected
                              ? [...(prev[q.id] ?? []), label]
                              : (prev[q.id]?.filter((v) => v !== label) ?? [])
                            : [label],
                        }))
                        if (!q.multiple) setCustom((prev) => ({ ...prev, [q.id]: '' }))
                      }}
                    />
                    {label}
                  </label>
                ))}
                {q.freeText && (
                  <input
                    aria-label={q.prompt}
                    maxLength={8000}
                    value={custom[q.id] ?? ''}
                    onChange={(e) => {
                      setCustom({ ...custom, [q.id]: e.target.value })
                      if (!q.multiple) setChoices({ ...choices, [q.id]: [] })
                    }}
                  />
                )}
              </fieldset>
            ))}
            <button
              type="button"
              disabled={
                disabled ||
                busy ||
                interaction.questions.some(
                  (q) => !q.optional && !choices[q.id]?.length && !custom[q.id]?.trim(),
                )
              }
              onClick={() => void answer('answer')}
            >
              提交回答
            </button>
          </>
        ) : (
          <small>此问题请在 CodexHost Web 回答。</small>
        ))}
      {interaction.description && <pre>{interaction.description}</pre>}
      {actions.some((action) => action.stopsTurn) && (
        <small>选择“拒绝并停止本轮”会中断当前轮次。</small>
      )}
      <div className="chs-approval-actions">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            className={action.effect === 'deny' ? 'deny' : 'allow'}
            disabled={busy || disabled}
            onClick={() => void answer(action.id)}
          >
            {action.label}
          </button>
        ))}
      </div>
      {error && <div className="chs-error">{error}</div>}
    </div>
  )
}

function ChatConsentDialog({
  machineId,
  machineName,
  onCancel,
  onConfirmed,
}: {
  machineId: string
  machineName: string
  onCancel(): void
  onConfirmed(): void | Promise<void>
}): React.ReactElement {
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="chs-dialog-backdrop">
      <div
        className="chs-dialog"
        role="dialog"
        aria-label={`开启 ${machineName} 的 CodexHost 对话`}
      >
        <strong>开启 {machineName} 的 CodexHost 对话</strong>
        <p>即将允许 Studio 向 {machineName} 上的 CodexHost 发起 AI 对话。请知悉：</p>
        <ol>
          <li>
            CodexHost 登录令牌拥有这台电脑的完整控制权限，与 Web、手机端共用，无法单独吊销 Studio。
          </li>
          <li>这个开关只是 Studio 侧的确认，不是系统级的安全隔离。</li>
          <li>Studio 不会自动批准任何写入或命令执行，每次都需要你审批。</li>
        </ol>
        <label>
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          我已了解以上风险，允许在这台电脑上发起对话
        </label>
        {error && <div className="chs-error">{error}</div>}
        <div className="chs-dialog-actions">
          <button type="button" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            disabled={!checked}
            onClick={async () => {
              const result = await window.cclinkStudio.codexHostWorkspace.setChatEnabled({
                machineId,
                enabled: true,
              })
              if (!result.success) {
                setError(result.error.message)
                return
              }
              await onConfirmed()
            }}
          >
            确认开启并发送
          </button>
        </div>
      </div>
    </div>
  )
}

/** Session list of a CodexHost workspace: only sessions Studio created (ADR 0045 §3). */
export function CodexHostSessionsList(): React.ReactElement {
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  if (workspaceRef.kind !== 'remote' || workspaceRef.transport !== 'codexhost') {
    return <div className="cclink-panel-state">当前不是 CodexHost 工作空间</div>
  }
  return <CodexHostSessionsListFor workspaceRef={workspaceRef} />
}

function CodexHostSessionsListFor({
  workspaceRef,
}: {
  workspaceRef: RemoteWorkspaceRef
}): React.ReactElement {
  const { entry } = useWorkspaceEntry(workspaceRef)
  const sessions = entry?.data?.sessions ?? []
  const select = (id: string | null) => useCodexHostSessionStore.getState().select(workspaceRef, id)
  return (
    <div className="chs-session-list">
      <button type="button" onClick={() => select(null)}>
        ＋ 新会话
      </button>
      {sessions.length === 0 && (
        <div className="cclink-panel-state">还没有在 Studio 里建的 CodexHost 会话</div>
      )}
      {sessions.map((session) => (
        <button
          type="button"
          key={session.id}
          className={entry?.selectedSessionId === session.id ? 'active' : undefined}
          onClick={() => select(session.id)}
        >
          <strong>{session.title}</strong>
          <small>
            {CODEXHOST_HARNESS_LABEL[session.harness]} ·{' '}
            {new Date(session.updatedAt).toLocaleString()}
          </small>
        </button>
      ))}
    </div>
  )
}
