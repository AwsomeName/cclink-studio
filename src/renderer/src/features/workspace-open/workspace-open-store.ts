import { create } from 'zustand'

export type WorkspaceOpenStep =
  | 'sources'
  | 'remote'
  | 'codexhost'
  | 'create'
  | 'git'
  | 'more'
  | 'devices'
  | 'git-url'

interface WorkspaceOpenState {
  open: boolean
  step: WorkspaceOpenStep
  initialCodexHostMachineId: string | null
  initialCclinkServerId: string | null
  show: (step?: WorkspaceOpenStep, options?: { initialMachineId?: string | null }) => void
  showRemote: (serverId?: string) => void
  showSources: () => void
  close: () => void
}

/**
 * 只拥有统一打开入口的瞬时 UI 状态；活动工作空间仍由 workspace-store 唯一持有。
 */
export const useWorkspaceOpenStore = create<WorkspaceOpenState>((set) => ({
  open: false,
  step: 'sources',
  initialCodexHostMachineId: null,
  initialCclinkServerId: null,
  show: (step = 'sources', options) =>
    set({
      open: true,
      step,
      initialCodexHostMachineId: options?.initialMachineId ?? null,
      initialCclinkServerId: null,
    }),
  showRemote: (serverId) =>
    set({
      open: true,
      step: 'remote',
      initialCodexHostMachineId: null,
      initialCclinkServerId: serverId ?? null,
    }),
  showSources: () =>
    set({ step: 'sources', initialCodexHostMachineId: null, initialCclinkServerId: null }),
  close: () =>
    set({
      open: false,
      step: 'sources',
      initialCodexHostMachineId: null,
      initialCclinkServerId: null,
    }),
}))
