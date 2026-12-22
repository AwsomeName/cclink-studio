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
