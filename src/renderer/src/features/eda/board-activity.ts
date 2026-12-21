import { create } from 'zustand'
import type { BoardActivity, WorkbenchOpenFileRequest } from '@shared/ipc/eda'

export type BoardNotice = WorkbenchOpenFileRequest & {
  dismissed?: true
  conversationId: string
  board: BoardActivity
}
interface BoardActivityState {
  entries: BoardNotice[]
  receive: (request: WorkbenchOpenFileRequest) => void
  dismiss: (entry: BoardNotice) => void
}

// Transient pointers to workbench tabs. Document and review state stay in EDA.
export const useBoardActivity = create<BoardActivityState>((set, get) => ({
  entries: [],
  receive(request) {
    const { board, conversationId } = request
    if (!board || !conversationId) return
    // A repeated read (e.g. checking pads) must not replace a pending start or a step.
    if (
      board.phase === 'ready' &&
      get().entries.some(
        (e) =>
          e.workspaceKey === request.workspaceKey &&
          e.conversationId === conversationId &&
          e.path === request.path &&
          e.board.runId === board.runId &&
          e.board.revision === board.revision,
      )
    )
      return
    set(({ entries }) => ({
      entries: [
        { ...request, board, conversationId },
        ...entries.filter(
          (e) =>
            e.workspaceKey !== request.workspaceKey ||
            e.conversationId !== conversationId ||
            e.path !== request.path,
        ),
      ].slice(0, 64),
    }))
  },
  dismiss(entry) {
    // Hiding the card must not cancel a visible editor's pending paint receipt.
    set(({ entries }) => ({
      entries:
        entry.board.phase === 'applied' && entry.board.ticket
          ? entries.map((e) => (e === entry ? { ...e, dismissed: true as const } : e))
          : entries.filter((e) => e !== entry),
    }))
  },
}))
