import { create } from 'zustand'
import type { Source } from './search-model'

export const useSearchStore = create<{
  open: boolean
  source: Source
  query: string
  all: boolean
  index: number
}>(() => ({
  open: false,
  source: 'local',
  query: '',
  all: false,
  index: 0,
}))
export const updateSearch = useSearchStore.setState
export function closeSearch() {
  updateSearch({ open: false })
}
