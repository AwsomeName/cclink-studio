import { deskRuntimeBinding } from '@shared/owner/overrides'
import { agentRoleRefsEqual } from '@shared/agent-role'
import { useAgentStore } from '../../stores/agent-store'
import type { WorkspaceHome } from '@shared/owner/affair'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeForPath } from './affair-home'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { create } from 'zustand'
import {
  ownerDeskConversation,
  type OwnerProfile,
  type OwnerProfileInput,
} from '@shared/owner/profile'

/**
 * Renderer projection of Owner profiles (ADR 0038). The main process's OwnerProfileService is the
 * only writer; this store only mirrors what it returns.
 */
type State = {
  items: OwnerProfile[]
  deletedNames: Record<string, string>
  loaded: boolean
  error: string
  /** Owner to preselect in the next "new affair" form (set when starting from an Owner). */
  preselect: string | null
  load: () => Promise<void>
  create: (input: OwnerProfileInput, claimHome?: WorkspaceHome) => Promise<OwnerProfile>
  update: (id: string, input: OwnerProfileInput) => Promise<OwnerProfile>
  setSetting: (
    id: string,
    change: import('@shared/owner/overrides').BotSettingChange,
  ) => Promise<void>
  setStatus: (id: string, status: OwnerProfile['status']) => Promise<OwnerProfile>
  setPreselect: (id: string | null) => void
}

const put = (items: OwnerProfile[], p: OwnerProfile) =>
  items.some((x) => x.id === p.id) ? items.map((x) => (x.id === p.id ? p : x)) : [...items, p]

export const useOwnerProfiles = create<State>((set, get) => ({
  items: [],
  deletedNames: {},
  loaded: false,
  error: '',
  preselect: null,
  load: async () => {
    try {
      const { items, error, deletedNames } = await window.cclinkStudio.ownerProfiles.list()
      set({ items, deletedNames: deletedNames ?? {}, error: error ?? '', loaded: true })
    } catch (e) {
      set({ error: 'Bot 档案读取失败：' + String(e), loaded: true })
    }
  },
  create: async (input, claimHome) => {
    const active = useWorkspaceStore.getState().activeWorkspaceRef
    const home =
      active.kind === 'local'
        ? homeForPath(active.path, useFixedSpacesStore.getState().spaces)
        : active
    const p = await window.cclinkStudio.ownerProfiles.create({
      ...input,
      workspaceHome: claimHome ?? (home.kind === 'global' ? { kind: 'personal' } : home),
    })
    if ('code' in p) throw Object.assign(Error(p.error), { code: p.code })
    set({ items: put(get().items, p) })
    return p
  },
  update: async (id, input) => {
    const previous = get().items.find((item) => item.id === id)
    const desk = ownerDeskConversation(id)
    const previousSessionId = useAgentStore.getState().conversations[desk]?.sessionId
    const p = await window.cclinkStudio.ownerProfiles.update(id, input)
    const agent = useAgentStore.getState()
    if (
      previous &&
      !agentRoleRefsEqual(previous.roleRef, p.roleRef) &&
      previousSessionId &&
      agent.conversations[desk]?.sessionId === previousSessionId
    )
      agent.setSessionId(null, desk)
    set({ items: put(get().items, p) })
    return p
  },
  setSetting: async (id, change) => {
    const p = await window.cclinkStudio.ownerProfiles.setSetting(id, change)
    set({ items: put(get().items, p) })
    if (change.key === 'desk') {
      const desk = ownerDeskConversation(id)
      const agent = useAgentStore.getState()
      if (
        agent.conversations[desk] &&
        !agent.conversations[desk].messages.some((m) => m.role === 'user')
      )
        agent.setRuntimeBinding(
          deskRuntimeBinding(await window.cclinkStudio.ownerProfiles.deskRuntime(id)),
          desk,
        )
    }
  },
  setStatus: async (id, status) => {
    const p = await window.cclinkStudio.ownerProfiles.setStatus(id, status)
    set({ items: put(get().items, p) })
    return p
  },
  setPreselect: (preselect) => set({ preselect }),
}))

export const activeOwners = (items: OwnerProfile[]) => items.filter((p) => p.status === 'active')
export const ownerById = (items: OwnerProfile[], id: string | null | undefined) =>
  id ? items.find((p) => p.id === id) : undefined

type MemoryState = {
  entries: Record<string, import('@shared/owner/memory').MemoryEntry[]>
  error: string
  load: (ownerId: string) => Promise<void>
  confirm: (ownerId: string, id: string, text?: string) => Promise<void>
  remove: (ownerId: string, id: string) => Promise<void>
}

/** Mirror of one Owner's memory; OwnerMemoryService in the main process is the only writer. */
export const useOwnerMemory = create<MemoryState>((set, get) => ({
  entries: {},
  error: '',
  load: async (ownerId) => {
    try {
      const list = await window.cclinkStudio.ownerMemory.list(ownerId)
      set({ entries: { ...get().entries, [ownerId]: list }, error: '' })
    } catch (e) {
      set({ error: '记忆读取失败：' + String(e) })
    }
  },
  confirm: async (ownerId, id, text) => {
    await window.cclinkStudio.ownerMemory.confirm(ownerId, id, text ?? null)
    await get().load(ownerId)
  },
  remove: async (ownerId, id) => {
    await window.cclinkStudio.ownerMemory.remove(ownerId, id)
    await get().load(ownerId)
  },
}))
export const pendingMemory = (entries: import('@shared/owner/memory').MemoryEntry[] | undefined) =>
  (entries ?? []).filter((e) => e.status === 'pending')
