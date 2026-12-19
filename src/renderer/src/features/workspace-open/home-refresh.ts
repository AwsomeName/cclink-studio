import { createContext, useContext } from 'react'

// Invalidate reads in the mounted home. Remounting would discard drafts and native views.
export const HomeRefresh = createContext<{
  revision: number
  drafting: boolean
  setDrafting?: (editing: boolean) => void
}>({ revision: 0, drafting: false })

export const useHomeRefresh = () => useContext(HomeRefresh)
