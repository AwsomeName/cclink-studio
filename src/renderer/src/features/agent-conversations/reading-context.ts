import { createContext } from 'react'

// Optional text-only reference for a user-initiated turn in the local panel.
// The page owns the scope. Background calls and other conversations never inherit it.
export const ReadingContext = createContext<{
  source: string
  conversationId: string
  materials: string
  label: string
} | null>(null)
