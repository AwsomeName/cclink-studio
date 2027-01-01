import { useToastStore } from '../components/common/Toast'
import { create } from 'zustand'
import type { TerminalCommandConfirmationRequest } from '../types'
import {
  terminalExecutionPatch,
  terminalExecutionLine,
  type TerminalControl,
  type TerminalExecutionEvent,
} from '@shared/terminal'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'

export interface TerminalOutputLine {
  id: string
  sessionId: string
  kind: 'command' | 'stdout' | 'stderr' | 'system' | 'error'
  text: string
  timestamp: number
}

/** Host 控制状态，加上可能在其他项目期间收到的终态。 */
export type TerminalAccess = TerminalControl | 'exited' | 'error'

export function isTerminalAccessEnded(
  access: TerminalAccess | undefined,
): access is 'exited' | 'error' {
  return access === 'exited' || access === 'error'
}

function projectTerminalAccess(
  current: TerminalAccess | undefined,
  event: TerminalExecutionEvent,
): TerminalAccess | undefined {
  switch (event.kind) {
    case 'started':
      return undefined
    case 'control':
      // 迟到的控制回执不能让已结束的终端恢复输入。
      return isTerminalAccessEnded(current) ? current : event.control
    case 'exit':
      return 'exited'
    case 'error':
      return 'error'
    default:
      return current
  }
}

interface TerminalState {
  /** 按 session 保留的临时投影，切换项目后仍可用；不持久化。 */
  accessBySessionId: Record<string, TerminalAccess | undefined>
  /** 主进程 session 的可丢弃投影，不在 renderer 持久化执行状态。 */
  sessions: TerminalSessionSnapshot[]
  mergeSessions: (sessions: TerminalSessionSnapshot[]) => void
  pendingConfirmations: TerminalCommandConfirmationRequest[]
  outputBySessionId: Record<string, TerminalOutputLine[]>
  addPendingConfirmation: (request: TerminalCommandConfirmationRequest) => void
  removePendingConfirmation: (id: string) => void
  clearPendingConfirmations: () => void
  /** reset 用这一行替换已有输出（远端屏幕快照）。 */
  appendOutputLine: (line: Omit<TerminalOutputLine, 'id'>, reset?: boolean) => void
  appendExecutionEvent: (event: TerminalExecutionEvent) => void
  restoreOutput: (sessionId: string, record: TerminalSessionSnapshot) => void
  clearOutput: (sessionId: string) => void
}

const MAX_OUTPUT_LINES_PER_SESSION = 1000

export const useTerminalStore = create<TerminalState>((set) => ({
  accessBySessionId: {},
  sessions: [],
  mergeSessions: (sessions) =>
    set((state) => {
      return {
        sessions: sessions
          .filter((session) => session.codeBlockSource)
          .map((session) => {
            const previous = state.sessions.find((item) => item.sessionId === session.sessionId)
            return previous && previous.updatedAt > session.updatedAt ? previous : session
          }),
      }
    }),
  pendingConfirmations: [],
  outputBySessionId: {},

  addPendingConfirmation: (request) =>
    set((state) => {
      const existing = state.pendingConfirmations.find((item) => item.id === request.id)
      if (existing) {
        return {
          pendingConfirmations: state.pendingConfirmations.map((item) =>
            item.id === request.id ? request : item,
          ),
        }
      }
      return {
        pendingConfirmations: [...state.pendingConfirmations, request],
      }
    }),

  removePendingConfirmation: (id) =>
    set((state) => ({
      pendingConfirmations: state.pendingConfirmations.filter((request) => request.id !== id),
    })),

  clearPendingConfirmations: () => set({ pendingConfirmations: [] }),

  appendOutputLine: (line, reset = false) =>
    set((state) => {
      const current = reset ? [] : (state.outputBySessionId[line.sessionId] ?? [])
      const next = [
        ...current,
        {
          ...line,
          id: `terminal-output-${line.timestamp}-${current.length}-${Math.random().toString(36).slice(2, 8)}`,
        },
      ].slice(-MAX_OUTPUT_LINES_PER_SESSION)
      return {
        outputBySessionId: {
          ...state.outputBySessionId,
          [line.sessionId]: next,
        },
      }
    }),

  appendExecutionEvent: (event) => {
    if (event.kind === 'shell') return
    set((state) => {
      const current = state.accessBySessionId[event.sessionId]
      const next = projectTerminalAccess(current, event)
      return next === current
        ? state
        : { accessBySessionId: { ...state.accessBySessionId, [event.sessionId]: next } }
    })
    const patch = terminalExecutionPatch(event)
    if (patch)
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.sessionId === event.sessionId ? { ...session, ...patch } : session,
        ),
      }))
    const line = terminalExecutionLine(event)
    if (line)
      useTerminalStore
        .getState()
        .appendOutputLine(
          { sessionId: event.sessionId, ...line },
          event.kind === 'output' && event.reset === true,
        )
  },

  restoreOutput: (sessionId, record) =>
    set((state) => {
      if (
        sessionId !== record.sessionId ||
        state.outputBySessionId[sessionId] ||
        !record.outputBuffer
      )
        return state
      const lines = record.outputBuffer.flatMap((line) =>
        line.kind === 'input' ? [] : [{ ...line, kind: line.kind, sessionId }],
      )
      return { outputBySessionId: { ...state.outputBySessionId, [sessionId]: lines } }
    }),

  clearOutput: (sessionId) => {
    void window.cclinkStudio.terminal.access({ action: 'clear', sessionId }).catch(() => {
      useToastStore.getState().show('终端读取范围未能同步清空，请移除会话中的终端挂载', 'error')
    })
    set((state) => {
      const next = { ...state.outputBySessionId }
      // An explicit clear must suppress the Tab snapshot on the next mount.
      next[sessionId] = []
      return { outputBySessionId: next }
    })
  },
}))
