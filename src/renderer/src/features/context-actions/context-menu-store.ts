import { create } from 'zustand'
import { workspaceRefKey } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  type WorkspaceTarget,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import type { ContextTarget } from './context-target'

export type ContextMenuCloseReason =
  | 'execute'
  | 'escape'
  | 'outside'
  | 'blur'
  | 'workspace-switch'
  | 'target-invalidated'
  | 'native-browser-menu'

export interface RowMenuAnchor {
  element: HTMLElement
  beginRename?: () => void
  onExecuted: (commandId: string) => void
}

export interface ShowContextMenuInput {
  rowAnchor?: RowMenuAnchor
  target: ContextTarget
  x: number
  y: number
  focusReturn?: HTMLElement | null
  browserPreviewDataUrl?: string | null
}

interface ContextMenuState {
  rowAnchor?: RowMenuAnchor
  open: boolean
  menuId: number
  x: number
  y: number
  target: ContextTarget | null
  focusReturn: HTMLElement | null
  browserPreviewDataUrl: string | null
  workspaceTarget?: WorkspaceTarget
  workspaceKeyAtOpen: string | null
  editingContributionId: string | null
  choosingContributionId: string | null
  inputValue: string
  show: (input: ShowContextMenuInput) => void
  hide: (reason?: ContextMenuCloseReason) => void
  beginInlineEdit: (contributionId: string, initialValue: string) => void
  setChoosing: (contributionId: string | null) => void
  setInputValue: (value: string) => void
  cancelInlineEdit: () => void
  clearBrowserPreview: () => void
}

let nextMenuId = 1

export const useContextMenuStore = create<ContextMenuState>((set, get) => ({
  open: false,
  menuId: 0,
  x: 0,
  y: 0,
  target: null,
  focusReturn: null,
  browserPreviewDataUrl: null,
  workspaceTarget: undefined,
  workspaceKeyAtOpen: null,
  editingContributionId: null,
  choosingContributionId: null,
  inputValue: '',

  show: ({ target, x, y, rowAnchor, focusReturn = null, browserPreviewDataUrl = null }) =>
    set({
      open: true,
      rowAnchor,
      menuId: nextMenuId++,
      x,
      y,
      target,
      focusReturn,
      browserPreviewDataUrl,
      workspaceTarget: captureActiveWorkspaceTarget(),
      workspaceKeyAtOpen: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
      editingContributionId: null,
      choosingContributionId: null,
      inputValue: '',
    }),

  hide: (reason = 'outside') => {
    const { focusReturn, rowAnchor, workspaceTarget, menuId } = get()
    set({
      open: false,
      rowAnchor: undefined,
      x: 0,
      y: 0,
      target: null,
      focusReturn: null,
      editingContributionId: null,
      choosingContributionId: null,
      inputValue: '',
    })
    if (
      (reason === 'escape' || reason === 'outside') &&
      (!rowAnchor || reason === 'escape') &&
      focusReturn?.isConnected
    ) {
      requestAnimationFrame(() => {
        // Escape may be followed immediately by a click or a keyboard action in the editor.
        const doc = focusReturn.ownerDocument
        if (
          doc?.activeElement &&
          doc.activeElement !== doc.body &&
          doc.activeElement !== doc.documentElement
        )
          return
        if (
          !get().open &&
          get().menuId === menuId &&
          workspaceTarget &&
          isWorkspaceTargetCurrent(workspaceTarget) &&
          focusReturn.isConnected
        )
          focusReturn.focus()
      })
    }
  },

  beginInlineEdit: (editingContributionId, inputValue) =>
    set({ editingContributionId, inputValue }),
  setChoosing: (choosingContributionId) => set({ choosingContributionId }),
  setInputValue: (inputValue) => set({ inputValue }),
  cancelInlineEdit: () => set({ editingContributionId: null, inputValue: '' }),
  clearBrowserPreview: () => set({ browserPreviewDataUrl: null }),
}))
