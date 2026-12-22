import { createContext } from 'react'
import type { SearchPolicy } from '@shared/web-search/web-search-types'

export type SearchProposal = { base: SearchPolicy; next: SearchPolicy }
export const SearchProposalContext = createContext<((proposal: SearchProposal) => void) | null>(
  null,
)
