import { createContext } from 'react'

// Optional reading scope for a user-initiated turn in the local panel.
// The page owns the scope. Background calls and other conversations never inherit it.
export interface ReadingScope {
  scope: string
  source: string
  conversationId: string
  materials: string
  label: string
}

export const ReadingContext = createContext<ReadingScope | null>(null)

// Optional workspace-file context for the Project Journal page so the standard local Agent
// can directly edit `生成规则.md` and today's journal document via unified main-process permissions.
export interface JournalEditScope {
  kind: 'journal-edit'
  rulesPath: string
  todayPath?: string
  viewing: 'doc' | 'rules'
}

export const JournalEditContext = createContext<JournalEditScope | null>(null)
