import { useEffect, useState } from 'react'
import { isTerminalFinalStatus, sameTerminalRuntime } from '@shared/terminal'
import type { TerminalSessionSummary } from '@shared/ipc/terminal'
import { sameWorkspaceIdentity, workspaceRefLabel, type WorkspaceRef } from '@shared/workspace-ref'
import { IconPlus, IconTerminal } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useTabStore, revealTabScope } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import type { Tab } from '../../types'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { resumeTerminal } from '../context-actions/domains/terminal-context-actions'
import { runProjectCommand, useTerminalReason } from '../workspace-open/project-tools'
import { revealConversationTerminal } from './conversation-terminal-command'
import './terminal-sidebar.css'

const PAGE_SIZE = 20
type Row = { session: TerminalSessionSummary; tab?: Tab }

export function groupTerminals(
  sessions: TerminalSessionSummary[],
  tabs: Tab[],
  ref: WorkspaceRef,
  limit = PAGE_SIZE,
) {
  const local = sessions.filter((s) => sameWorkspaceIdentity(s.runtime.workspaceRef, ref))
  const byId = new Map(local.map((s) => [s.sessionId, s]))
  const previous = new Set<string>()
  const openIds = new Set<string>()
  const opened: Row[] = []
  const background: Row[] = []
  const history: Row[] = []
  for (const tab of tabs) {
    const source =
      tab.type === 'terminal'
        ? tab.terminal
        : tab.type === 'terminal-record'
          ? tab.terminalRecord
          : undefined
    if (!source?.sessionId || !sameWorkspaceIdentity(source.runtime.workspaceRef, ref)) continue
    const id = source.sessionId
    if (openIds.has(id)) continue
    openIds.add(id)
    const parent = source.resumedFromSessionId && byId.get(source.resumedFromSessionId)
    if (parent && parent.sessionId !== id && sameTerminalRuntime(parent.runtime, source.runtime))
      previous.add(parent.sessionId)
    const session = byId.get(id) ?? {
      sessionId: id,
      runtime: source.runtime,
      status: source.status,
      attachable: false,
      fromCodeBlock: !!source.codeBlockSource,
      createdAt: tab.terminalRecord?.createdAt ?? 0,
      updatedAt: tab.terminalRecord?.updatedAt ?? 0,
      lastCommand: tab.terminalRecord?.lastCommand,
      lastCwd: tab.terminalRecord?.lastCwd,
    }
    opened.push({ session, tab })
  }
  // Fold only ended ancestors. Break a corrupt cycle at its newest visible member.
  const visited = new Set<string>()
  for (const tip of [...opened.map((row) => row.session), ...local]) {
    let cursor: TerminalSessionSummary | undefined = tip
    const path = new Set<string>()
    while (cursor?.resumedFromSessionId && !visited.has(cursor.sessionId)) {
      visited.add(cursor.sessionId)
      path.add(cursor.sessionId)
      const parent = byId.get(cursor.resumedFromSessionId)
      if (
        !parent ||
        !isTerminalFinalStatus(parent.status) ||
        !sameTerminalRuntime(parent.runtime, tip.runtime) ||
        path.has(parent.sessionId)
      )
        break
      previous.add(parent.sessionId)
      cursor = parent
    }
  }
  for (const session of byId.values()) {
    if (openIds.has(session.sessionId)) continue
    if (!isTerminalFinalStatus(session.status)) {
      if (session.attachable) background.push({ session })
    } else if (!previous.has(session.sessionId)) history.push({ session })
  }
  return { opened, background, history: history.slice(0, limit), more: history.length > limit }
}

const time = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

export function TerminalSidebarView({ workspaceRef }: { workspaceRef: WorkspaceRef }) {
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const reason = useTerminalReason()
  const [sessions, setSessions] = useState<TerminalSessionSummary[]>([])
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const tabIds = tabs
    .map((tab) => tab.terminal?.sessionId ?? tab.terminalRecord?.sessionId)
    .filter(Boolean)
    .join('|')
  useEffect(() => {
    let generation = 0
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      const version = ++generation
      try {
        const next = await window.cclinkStudio.terminal.listSessionSummaries()
        if (version === generation) {
          setSessions(next)
          setError('')
        }
      } catch (e) {
        if (version === generation) setError(String(e))
      }
    }
    void refresh()
    const off = window.cclinkStudio.terminal.onExecutionEvent((event) => {
      if (!['started', 'exit', 'error', 'shell'].includes(event.kind)) return
      clearTimeout(timer)
      timer = setTimeout(refresh, 500)
    })
    return () => {
      generation++
      clearTimeout(timer)
      off()
    }
  }, [tabIds, workspaceRef])

  const { opened, background, history, more } = groupTerminals(sessions, tabs, workspaceRef, limit)
  const report = (error: unknown) => useToastStore.getState().show(String(error), 'error')
  const show = async ({ tab, session }: Row) => {
    if (tab) {
      revealTabScope(tab)
      await activateOrFocusTab(tab.id)
      return
    }
    const target = captureActiveWorkspaceTarget()
    const record = await window.cclinkStudio.terminal.readSession({ sessionId: session.sessionId })
    if (!isWorkspaceTargetCurrent(target)) return
    if (!record) throw Error('终端记录已淘汰')
    if (isTerminalFinalStatus(session.status) && !isTerminalFinalStatus(record.status))
      throw Error('终端状态已变化')
    revealConversationTerminal(record)
  }
  const group = (name: string, rows: Row[], canResume = false) => (
    <section className="sidebar-section" aria-label={name}>
      <h3>{name}</h3>
      {!rows.length && <div className="project-panel-empty">暂无{name}终端</div>}
      {rows.map((row) => {
        const { session, tab } = row
        const title =
          session.lastCommand ||
          tab?.title ||
          '终端 · ' + workspaceRefLabel(session.runtime.workspaceRef)
        const directory = session.lastCwd ?? session.runtime.cwd ?? '默认目录'
        const failure = session.exitCode ? '退出码 ' + session.exitCode : session.errorMessage
        return (
          <div key={session.sessionId} className="terminal-list-row">
            <button
              type="button"
              className={
                'project-panel-row ' +
                (canResume ? 'terminal-sidebar-history' : 'terminal-sidebar-session') +
                ' status-' +
                session.status +
                (tab?.id === active ? ' active' : '')
              }
              onClick={() => void show(row).catch(report)}
              title={[title, directory, failure].filter(Boolean).join('\n')}
            >
              <IconTerminal size={14} />
              <span className="project-panel-row-main">
                <span className="project-panel-row-title">{title}</span>
                <span className="project-panel-row-meta">
                  <span>{directory}</span>
                  {session.updatedAt ? time.format(session.updatedAt) : ''}
                </span>
                {failure && <span className="terminal-sidebar-error">{failure}</span>}
              </span>
            </button>
            {canResume && (
              <button
                type="button"
                disabled={!!reason}
                title={reason}
                className="page-bar-button bordered"
                onClick={() => void resumeTerminal(session, { auto: false }).catch(report)}
              >
                {session.runtime.transport === 'codexhost' ? '另开终端' : '继续'}
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
  return (
    <div className="terminal-list">
      <button
        type="button"
        className="page-bar-button bordered"
        title={reason}
        disabled={!!reason}
        onClick={() => void runProjectCommand('terminal.newTab')}
      >
        <IconPlus size={14} />
        新建终端
      </button>
      {reason && <div className="project-operations-message">{reason}</div>}
      {error && (
        <div role="alert" className="terminal-sidebar-error">
          {error}
        </div>
      )}
      {group('已打开', opened)}
      {group('后台运行', background)}
      {group('历史', history, true)}
      {more && (
        <button className="page-bar-button" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
          显示更多
        </button>
      )}
    </div>
  )
}
