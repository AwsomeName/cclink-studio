import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  CodexRecoveryApplyResult,
  CodexRecoveryItem,
  CodexRecoveryScanResult,
} from '@shared/codex-recovery'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import {
  flushAgentConversationWorkspaceState,
  reloadSavedConversations,
} from '../../stores/agent-store'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { formatRelativeSessionTime } from './session-sidebar-primitives'
import './codex-recovery-dialog.css'

type Phase =
  | { step: 'scanning' }
  | { step: 'choosing'; result: CodexRecoveryScanResult }
  | { step: 'applying'; result: CodexRecoveryScanResult }
  | { step: 'done'; titles: Map<string, string>; outcome: CodexRecoveryApplyResult }
  | { step: 'failed'; message: string }

const errorText = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : '操作失败，请重试'

/** Imports selected local transcripts after a fresh main-process comparison. */
export function CodexRecoveryDialog({
  workspacePath,
  hubSource,
  onClose,
}: {
  workspacePath: string
  hubSource?: string
  onClose: () => void
}): React.ReactElement {
  const [phase, setPhase] = useState<Phase>({ step: 'scanning' })
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const closeButton = useRef<HTMLButtonElement>(null)
  const busy = phase.step === 'applying'
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(!busy, onClose)

  useEffect(() => {
    closeButton.current?.focus()
    let current = true
    void (async () => {
      try {
        // Compare against what is on screen, not an older saved copy.
        await flushAgentConversationWorkspaceState()
        const response = await window.cclinkStudio.codexRecovery.scan(
          workspacePath,
          getWorkspaceStateOwnerKey(),
        )
        if (!current) return
        if (!response.success) {
          setPhase({ step: 'failed', message: response.error })
          return
        }
        setSelected(
          new Set(
            response.value.items.filter((item) => item.preselected).map((item) => item.threadId),
          ),
        )
        setPhase({ step: 'choosing', result: response.value })
      } catch (error) {
        if (current) setPhase({ step: 'failed', message: errorText(error) })
      }
    })()
    return () => {
      current = false
    }
  }, [workspacePath])

  const toggle = (id: string): void =>
    setSelected((previous) => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const apply = async (result: CodexRecoveryScanResult): Promise<void> => {
    setPhase({ step: 'applying', result })
    try {
      await flushAgentConversationWorkspaceState()
      const response = await window.cclinkStudio.codexRecovery.apply(
        workspacePath,
        getWorkspaceStateOwnerKey(),
        [...selected],
      )
      if (!response.success) {
        setPhase({ step: 'failed', message: response.error })
        return
      }
      const changed = response.value.flatMap((item) =>
        item.status === 'recovered' && item.conversationId ? [item.conversationId] : [],
      )
      const skipped = new Set(await reloadSavedConversations(workspacePath, changed, hubSource))
      setPhase({
        step: 'done',
        titles: new Map(result.items.map((item) => [item.threadId, item.title])),
        outcome: response.value.map((item) =>
          item.conversationId && skipped.has(item.conversationId)
            ? { ...item, message: '已导入，重新打开项目后显示' }
            : item,
        ),
      })
    } catch (error) {
      setPhase({ step: 'failed', message: errorText(error) })
    }
  }

  const row = (item: CodexRecoveryItem): React.ReactElement => (
    <li key={item.threadId}>
      <label>
        <input
          type="checkbox"
          checked={selected.has(item.threadId)}
          disabled={busy || item.busy}
          onChange={() => toggle(item.threadId)}
        />
        <span className="codex-recovery-title">{item.title}</span>
        <span className="codex-recovery-meta">
          {item.totalTurns} 轮 · {formatRelativeSessionTime(item.lastAt)}
        </span>
        {item.note && <small>{item.note}</small>}
      </label>
    </li>
  )

  return createPortal(
    <div
      className="codex-recovery-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="codex-recovery-title"
    >
      <div className="codex-recovery-dialog">
        <h3 id="codex-recovery-title">导入会话</h3>
        <p>从本机 Codex 和 Claude 导入当前项目的会话，不含思考过程和图片。</p>
        {phase.step === 'scanning' && <p role="status">正在读取本机会话记录…</p>}
        {phase.step === 'failed' && <p role="alert">{phase.message}</p>}
        {(phase.step === 'choosing' || phase.step === 'applying') && (
          <>
            {phase.result.items.length > 0 && (
              <ul>
                {(['studio', 'codex', 'claude'] as const).flatMap((source) => {
                  const items = phase.result.items.filter((item) => item.source === source)
                  return items.length
                    ? [
                        <li key={'group:' + source}>
                          <strong>
                            {source === 'studio'
                              ? 'Studio 缺失的内容'
                              : source === 'codex'
                                ? 'Codex'
                                : 'Claude'}
                          </strong>
                        </li>,
                        ...items.map(row),
                      ]
                    : []
                })}
              </ul>
            )}
            {phase.result.message && <p>{phase.result.message}</p>}
            {phase.result.hiddenCount > 0 && (
              <p>已隐藏 {phase.result.hiddenCount} 条自动任务或子 Agent 会话</p>
            )}
          </>
        )}
        {phase.step === 'done' && (
          <ul role="status">
            {phase.outcome.map((item) => (
              <li key={item.threadId} className={item.ok ? '' : 'codex-recovery-failed'}>
                <span className="codex-recovery-title">
                  {phase.titles.get(item.threadId) ?? '会话'}
                </span>
                <small>{item.message}</small>
              </li>
            ))}
          </ul>
        )}
        <div className="codex-recovery-actions">
          <button ref={closeButton} type="button" disabled={busy} onClick={onClose}>
            关闭
          </button>
          {(phase.step === 'choosing' || phase.step === 'applying') &&
            phase.result.items.length > 0 && (
              <button
                type="button"
                className="codex-recovery-primary"
                disabled={busy || selected.size === 0}
                onClick={() => void apply(phase.result)}
              >
                {busy ? '正在导入…' : `导入（${selected.size}）`}
              </button>
            )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
