import { useState, type RefObject } from 'react'
import { sameWorkspaceIdentity, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useTabStore } from '../../stores/tab-store'
import type { AgentMountedResource } from '../../types'
import {
  candidatePickerFromInput,
  resourceCompletionDraft,
  RESOURCE_BUTTON_PICKER,
  type CandidatePicker,
} from './candidate-picker'
import { mountTerminal } from './mount-terminal'
import { openMountedResource } from './open-mounted-resource'
import { tabResourceCandidate, type AgentResourceCandidate } from './view-model'

/** Main binds these grants to the real session on the first send. */
const PENDING_REMOTE_CONVERSATION = 'pending-remote'

/** Terminal mounting for every remote composer. Providers only own where the mounts are kept. */
export function useRemoteTerminalMounts({
  workspaceRef,
  endpointName,
  scopeKey,
  conversationId,
  mounted,
  updateMounts,
  draft,
  getDraft,
  setDraft,
  unavailable,
  canMount,
  canCommit,
  limit,
  detail,
  confirmsRevoke,
  onRevoked,
  inputRef,
}: {
  workspaceRef: RemoteWorkspaceRef
  endpointName: string
  scopeKey: string
  conversationId: string | null
  mounted: AgentMountedResource[]
  updateMounts: (change: (items: AgentMountedResource[]) => AgentMountedResource[]) => void
  draft: string
  getDraft: () => string
  setDraft: (text: string) => void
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
  inputRef: RefObject<HTMLTextAreaElement | null>
}) {
  const showToast = useToastStore((state) => state.show)
  const tabs = useTabStore((state) => state.tabs)
  const [picker, setPicker] = useState<CandidatePicker | null>(null)
  const [index, setIndex] = useState(0)
  const [revoking, setRevoking] = useState<Record<string, string>>({})
  const query = picker?.query.toLowerCase() ?? ''
  const candidates = tabs.flatMap((tab) => {
    if (
      tab.type !== 'terminal' ||
      !tab.terminal?.sessionId ||
      !sameWorkspaceIdentity(tab.terminal.runtime.workspaceRef, workspaceRef)
    )
      return []
    const item = tabResourceCandidate(tab)
    return item?.searchText.includes(query)
      ? [{ ...item, label: item.label + ' · ' + endpointName, ...(detail ? { detail } : {}) }]
      : []
  })

  const remove = (id: string): void => {
    const mount = mounted.find((item) => item.id === id)?.ref.terminalMount
    updateMounts((items) => items.filter((item) => item.id !== id))
    if (!mount) return
    onRevoked?.(mount)
    if (confirmsRevoke) setRevoking((previous) => ({ ...previous, [mount]: scopeKey }))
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
        setRevoking((previous) => {
          if (!(mount in previous)) return previous
          const next = { ...previous }
          delete next[mount]
          return next
        }),
      )
  }

  const pick = async (item: AgentResourceCandidate): Promise<void> => {
    if (unavailable || !canMount()) return
    setPicker(null)
    const existing = mounted.some((entry) => entry.id === item.id)
    if (!existing && mounted.length >= limit) {
      showToast(`最多挂载 ${limit} 个终端，请先移除不需要的终端`, 'info')
      return
    }
    if (existing) remove(item.id)
    const entry = await mountTerminal(item, conversationId ?? PENDING_REMOTE_CONVERSATION)
    if (!entry) return
    let added = false
    if (canMount() && canCommit?.() !== false)
      updateMounts((items) => {
        // Two quick picks of the same terminal must not leave a hidden second grant.
        added = items.length < limit && !items.some((other) => other.id === entry.id)
        return added ? [...items, entry] : items
      })
    if (!added) {
      void window.cclinkStudio.terminal
        .access({ action: 'revoke', mount: entry.ref.terminalMount })
        .catch(() => undefined)
      return
    }
    if (getDraft() === draft) setDraft(resourceCompletionDraft(draft, picker))
    inputRef.current?.focus()
  }

  return {
    onInput(text: string): void {
      setPicker(unavailable ? null : candidatePickerFromInput(text))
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
      mountedResources: { items: mounted, onRemove: remove, onOpen: openMountedResource },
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
