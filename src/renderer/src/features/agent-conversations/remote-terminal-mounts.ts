import type { ComposerEditorHandle } from '../../features/agent-composer/composer-handle'
import { useEffect, useState, type RefObject } from 'react'
import {
  workspaceRefKey,
  sameWorkspaceIdentity,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useTabStore } from '../../stores/tab-store'
import type { AgentMountedResource, Tab } from '../../types'
import {
  candidatePickerFromInput,
  pickInlineCandidate,
  resourceCompletionDraft,
  RESOURCE_BUTTON_PICKER,
  type CandidatePicker,
} from './candidate-picker'
import { parseMessageParts } from '@shared/message-parts'
import { overlaps, overlapNotice, remoteReferenceError } from './payload'
import { upsertMountedResource } from './tab-mounts'
import { mountTerminal } from './mount-terminal'
import { openMountedResource } from './open-mounted-resource'
import { tabResourceCandidate, type AgentResourceCandidate } from './view-model'

/** Main binds these grants to the real session on the first send. */
const PENDING_REMOTE_CONVERSATION = 'pending-remote'

interface RemoteTerminalTarget {
  workspaceRef: RemoteWorkspaceRef
  endpointName: string
  scopeKey: string
  conversationId: string | null
  mounted: AgentMountedResource[]
  getDraft?: () => string
  updateMounts: (change: (items: AgentMountedResource[]) => AgentMountedResource[]) => void
  /** Why terminals cannot be mounted right now. */
  unavailable: string | undefined
  /** Checked before and after main grants access: the composer may have moved on meanwhile. */
  canMount: () => boolean
  /** Checked only once access is granted: a send that started meanwhile would miss the mount. */
  canCommit?: () => boolean
  limit: number
  detail?: string
  /** The remote device must also acknowledge a revocation (CCLink). */
  confirmsRevoke?: boolean
  onRevoked?: (mount: string) => void
}

export function remoteTerminalActions(
  {
    workspaceRef,
    endpointName,
    getDraft,
    scopeKey,
    conversationId,
    mounted,
    updateMounts,
    unavailable,
    canMount,
    canCommit,
    limit,
    detail,
    confirmsRevoke,
    onRevoked,
  }: RemoteTerminalTarget,
  setRevoking?: React.Dispatch<React.SetStateAction<Record<string, string>>>,
) {
  const showToast = useToastStore.getState().show
  const candidate = (tab: Tab) => {
    if (
      tab.type !== 'terminal' ||
      !tab.terminal?.sessionId ||
      !sameWorkspaceIdentity(tab.terminal.runtime.workspaceRef, workspaceRef)
    )
      return
    const item = tabResourceCandidate(tab)
    if (item)
      return { ...item, label: item.label + ' · ' + endpointName, ...(detail ? { detail } : {}) }
  }
  const revoke = (mount: string): void => {
    onRevoked?.(mount)
    if (confirmsRevoke) setRevoking?.((previous) => ({ ...previous, [mount]: scopeKey }))
    void window.cclinkStudio.terminal
      .access({ action: 'revoke', mount })
      .catch(() =>
        showToast(
          confirmsRevoke
            ? '已停止授权新的读取，远程设备未确认撤销。此前已批准的读取可能完成。'
            : '终端已从会话移除，后续消息不再附带；撤销授权未确认。',
          'warning',
        ),
      )
      .finally(() =>
        setRevoking?.((previous) => {
          if (!(mount in previous)) return previous
          const next = { ...previous }
          delete next[mount]
          return next
        }),
      )
  }

  const remove = (id: string): void => {
    const item = mounted.find((entry) => entry.id === id)
    if (!item) return
    updateMounts((items) => items.filter((entry) => entry !== item))
    if (item.ref.terminalMount) revoke(item.ref.terminalMount)
    else onRevoked?.(id)
  }

  const full = (items: AgentMountedResource[]) =>
    items.filter((entry) => entry.ref.terminalMount).length >= limit

  const pick = async (item: AgentResourceCandidate): Promise<boolean> => {
    if (unavailable || !canMount()) return false
    const existing = mounted.find((entry) => entry.id === item.id)
    if (!existing && full(mounted)) {
      showToast(`最多挂载 ${limit} 个终端，请先移除不需要的终端`, 'info')
      return false
    }
    const limitReason = (items: AgentMountedResource[]) =>
      getDraft &&
      remoteReferenceError(
        getDraft(),
        [...items.filter((r) => r.id !== item.id), item],
        workspaceRefKey(workspaceRef)!,
        workspaceRef.transport,
      )
    const blocked = limitReason(mounted)
    if (blocked) {
      showToast(blocked, 'warning')
      return false
    }
    const entry = await mountTerminal(item, conversationId ?? PENDING_REMOTE_CONVERSATION)
    if (!entry) return false
    let added = false
    if (canMount() && canCommit?.() !== false)
      updateMounts((items) => {
        // A removal or another pick while waiting for the grant wins.
        if (items.find((other) => other.id === item.id) !== existing || (!existing && full(items)))
          return items
        if (limitReason(items)) return items
        added = true
        return upsertMountedResource(items, entry)
      })
    if (!added) {
      void window.cclinkStudio.terminal
        .access({ action: 'revoke', mount: entry.ref.terminalMount })
        .catch(() => undefined)
      return false
    }
    if (getDraft && overlaps(item, parseMessageParts(getDraft()).refs))
      showToast(overlapNotice, 'info')
    const previous = existing?.ref.terminalMount
    if (previous && previous !== entry.ref.terminalMount) revoke(previous)
    return true
  }
  return { candidate, remove, pick }
}

/** Both the Tab menu and the composer use the same grant and replacement path. */
export function useRemoteTerminalMounts(
  target: RemoteTerminalTarget & {
    draft: string
    getDraft: () => string
    setDraft: (text: string) => void
    inputRef: RefObject<ComposerEditorHandle | null>
  },
) {
  const { scopeKey, mounted, draft, getDraft, setDraft, unavailable, inputRef } = target
  const showToast = useToastStore((state) => state.show)
  const tabs = useTabStore((state) => state.tabs)
  const [picker, setPicker] = useState<CandidatePicker | null>(null)
  const [index, setIndex] = useState(0)
  const [revoking, setRevoking] = useState<Record<string, string>>({})
  useEffect(() => {
    setPicker(null)
    setIndex(0)
  }, [scopeKey])
  const actions = remoteTerminalActions(target, setRevoking)
  const query = picker?.query.toLowerCase() ?? ''
  const candidates = tabs.flatMap((tab) => {
    const item = actions.candidate(tab)
    return item?.searchText.includes(query) ? [item] : []
  })
  const pick = async (item: AgentResourceCandidate) => {
    setPicker(null)
    if (
      pickInlineCandidate(
        inputRef.current,
        picker,
        item,
        scopeKey,
        workspaceRefKey(target.workspaceRef),
        mounted,
      )
    )
      return
    if (!(await actions.pick(item))) return
    if (getDraft() === draft) setDraft(resourceCompletionDraft(draft, picker))
    inputRef.current?.focus()
  }

  return {
    onInput(text: string): void {
      setPicker(unavailable ? null : candidatePickerFromInput(text, inputRef.current?.selectionEnd))
      setIndex(0)
    },
    openMenu(): void {
      if (unavailable) return showToast(unavailable, 'info')
      if (!candidates.length && !picker) return showToast('请先打开当前远程项目的终端', 'info')
      setPicker(RESOURCE_BUTTON_PICKER)
      setIndex(0)
    },
    revoking: Object.values(revoking).includes(scopeKey),
    enhancements: {
      mountedResources: {
        emptyLabel: '挂载当前项目的终端（每条消息都带）',
        items: mounted,
        onRemove: actions.remove,
        onOpen: openMountedResource,
      },
      resourceCandidates: {
        open: !unavailable && picker?.kind === 'resource',
        items: candidates,
        selectedIndex: index,
        onActiveIndexChange: setIndex,
        onPick: pick,
        onRequestClose: () => setPicker(null),
      },
    },
  }
}
