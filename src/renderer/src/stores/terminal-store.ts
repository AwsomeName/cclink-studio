import { useToastStore } from '../components/common/Toast'
import { create } from 'zustand'
import type { TerminalCommandConfirmationRequest } from '../types'
import {
  terminalExecutionPatch,
  terminalExecutionLine,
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

interface TerminalState {
  /** 主进程 session 的可丢弃投影，不在 renderer 持久化执行状态。 */
  sessions: TerminalSessionSnapshot[]
  mergeSessions: (sessions: TerminalSessionSnapshot[]) => void
  pendingConfirmations: TerminalCommandConfirmationRequest[]
  outputBySessionId: Record<string, TerminalOutputLine[]>
  addPendingConfirmation: (request: TerminalCommandConfirmationRequest) => void
  removePendingConfirmation: (id: string) => void
  clearPendingConfirmations: () => void
  appendOutputLine: (line: Omit<TerminalOutputLine, 'id'>) => void
  appendExecutionEvent: (event: TerminalExecutionEvent) => void
  clearOutput: (sessionId: string) => void
}

const MAX_OUTPUT_LINES_PER_SESSION = 1000

export const useTerminalStore = create<TerminalState>((set) => ({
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

  appendOutputLine: (line) =>
    set((state) => {
      const current = state.outputBySessionId[line.sessionId] ?? []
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
    const patch = terminalExecutionPatch(event)
    if (patch)
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.sessionId === event.sessionId ? { ...session, ...patch } : session,
        ),
      }))
    const line = terminalExecutionLine(event)
    if (line) useTerminalStore.getState().appendOutputLine({ sessionId: event.sessionId, ...line })
  },

  clearOutput: (sessionId) => {
    void window.cclinkStudio.terminal.access({ action: 'clear', sessionId }).catch(() => {
      useToastStore.getState().show('终端读取范围未能同步清空，请移除会话中的终端挂载', 'error')
    })
    set((state) => {
      const next = { ...state.outputBySessionId }
      delete next[sessionId]
      return { outputBySessionId: next }
    })
  },
}))
