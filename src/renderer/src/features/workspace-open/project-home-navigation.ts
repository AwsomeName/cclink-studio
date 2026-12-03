import { create } from 'zustand'

/** Pages of an ordinary project's home tab: the landing page or 进度 (project journal). */
export type ProjectHomePage = 'home' | 'progress'
/** UI navigation only; the journal files stay the source of truth (docs/features/project-journal.md). */
export const useProjectHomeNavigation = create<{
  page: ProjectHomePage
  setPage: (page: ProjectHomePage) => void
}>((set) => ({ page: 'home', setPage: (page) => set({ page }) }))
