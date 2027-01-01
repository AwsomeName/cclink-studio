import { create } from 'zustand'
import type { ProductNode } from '@shared/app-development'
import type { AppDevelopmentViewProps } from './AppDevelopmentViews'
import type { TreeEdit } from './ProductTreeActions'

export type ProductView = AppDevelopmentViewProps & {
  process?: { id: string; discussion: string }
  treeEdit?: { node: ProductNode; action: TreeEdit }
  conversationId: string | null
  checking: boolean
}
export const empty: ProductView = {
  readOnly: false,
  process: undefined,
  onViewRun: undefined,
  treeEdit: undefined,
  snapshot: null,
  mockupOrigin: undefined,
  selected: null,
  selectedState: null,
  via: null,
  notice: '',
  actionBusy: false,
  actionFeedback: null,
  revealVersion: 0,
  conversationId: null,
  checking: true,
  onRefresh: () => {},
  onSelect: () => {},
  onSelectState: () => {},
  onTreeAction: undefined,
  onDefineAction: undefined,
  onDevelopAction: undefined,
  onReadCases: undefined,
  onCasesAction: undefined,
  onPreviewRound: undefined,
  onReadIterate: undefined,
  onIterateAction: undefined,
  casesReloadToken: 0,
  onClearFeedback: () => {},
  onReveal: () => {},
  onOverview: () => {},
}
export const useProduct = create<ProductView>(() => empty)
