import { useCallback, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'
import { localModelRuntimeKeySchema } from '@shared/agent-model'
import type { AgentPromptSuggestion } from '@shared/agent-protocol'
import {
  savedPromptSuggestion,
  type PromptSuggestionRequest,
  type PromptSuggestionResult,
} from '@shared/prompt-suggestion'
import { useSettingsStore } from '../../stores/settings-store'

export type SuggestionTurn = Pick<
  AgentPromptSuggestion,
  'workspaceKey' | 'conversationId' | 'runId'
> & {
  runtime: string
}
export type SuggestionSource = SuggestionTurn & {
  completed: boolean
  modelId?: string | null
  manualTurns?: () => PromptSuggestionRequest['recentTurns'] | undefined
}

export interface PromptSuggestionState {
  /** 仅隐藏，不丢弃槽位（如审批、提问、压缩、停止中、直接发送中、图片导入中、队列存在/暂停、临时不可用）。 */
  hidden?: boolean
  /** 本轮持久挂载（mountedSkills 与非瞬态 mountedResources）标识；仅相对基线新增时触发丢弃。 */
  persistentMountIds?: readonly string[]
}

// Only the preview is durable. Waiting (undefined), dismissed (null), and
// baselineMountIds are process-local so history alone can never open a new delivery window.
type Slot = SuggestionTurn & {
  suggestion?: string | null
  loadingRequestId?: string
  manualOwner?: symbol
  manualNotice?: { id: string; text: string }
  baselineMountIds?: ReadonlySet<string>
}
const storageKey = 'cclink.composer.suggestions.v1'
const limit = 256
const keyOf = (source: Pick<SuggestionTurn, 'workspaceKey' | 'conversationId'>) =>
  JSON.stringify([source.workspaceKey, source.conversationId])

function logSuggestion(event: string, detail: Record<string, unknown>) {
  console.info('[AgentSuggestion]', { stage: 'renderer', event, ...detail })
}

function shortId(value: string | undefined): string | undefined {
  return value ? value.slice(-8) : undefined
}

function restore() {
  const slots = new Map<string, Slot>()
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(entries)) {
      for (const entry of entries.slice(-limit)) {
        const parsed = savedPromptSuggestion.safeParse(entry)
        if (parsed.success) slots.set(keyOf(parsed.data), parsed.data)
      }
    }
  } catch {
    // An unavailable or damaged preview cache must not block the composer.
  }
  return slots
}

const useSlots = create(restore)
function replace(key: string, slot?: Slot) {
  const slots = new Map(useSlots.getState())
  slots.delete(key)
  if (slot) slots.set(key, slot)
  if (slots.size > limit) {
    const oldest = slots.keys().next().value!
    abortRequest(slots.get(oldest))
    slots.delete(oldest)
  }
  useSlots.setState(slots, true)
}

// The first change may clear a restored preview before this process has written anything.
let lastSavedJson: string | null | undefined
useSlots.subscribe((slots) => {
  const saved = [...slots.values()]
    .filter((slot) => typeof slot.suggestion === 'string' && slot.suggestion.length > 0)
    .map(({ workspaceKey, conversationId, runId, runtime, suggestion }) => ({
      workspaceKey,
      conversationId,
      runId,
      runtime,
      suggestion,
    }))
  const nextJson = saved.length ? JSON.stringify(saved) : null
  if (nextJson === lastSavedJson) return
  lastSavedJson = nextJson
  try {
    if (nextJson) localStorage.setItem(storageKey, nextJson)
    else localStorage.removeItem(storageKey)
  } catch {
    // Still share suggestions between mounted and background conversations.
  }
})

function clearIfDisabled() {
  if (useSettingsStore.getState().settings.promptSuggestions === false) {
    for (const slot of useSlots.getState().values()) abortRequest(slot)
    useSlots.setState(new Map(), true)
  }
}
useSettingsStore.subscribe(clearIfDisabled)
clearIfDisabled()

/** 在真实运行启动时幂等登记槽位，覆盖后台会话、队列自动派发与快速完成轮次。 */
export function registerPromptSuggestionTurn(
  turn: SuggestionTurn & { persistentMountIds?: readonly string[] },
) {
  if (useSettingsStore.getState().settings.promptSuggestions === false) return
  if (!turn.workspaceKey || !turn.conversationId || !turn.runId || !turn.runtime) return
  const key = keyOf(turn)
  const current = useSlots.getState().get(key)
  if (current && current.runId === turn.runId && current.runtime === turn.runtime) {
    if (current.baselineMountIds === undefined && turn.persistentMountIds !== undefined) {
      replace(key, { ...current, baselineMountIds: new Set(turn.persistentMountIds) })
    }
    return
  }
  abortRequest(current)
  replace(key, {
    workspaceKey: turn.workspaceKey,
    conversationId: turn.conversationId,
    runId: turn.runId,
    runtime: turn.runtime,
    ...(turn.persistentMountIds !== undefined
      ? { baselineMountIds: new Set(turn.persistentMountIds) }
      : {}),
  })
  logSuggestion('registered', {
    conversation: shortId(turn.conversationId),
    run: shortId(turn.runId),
    runtime: turn.runtime,
  })
}

/** 后端在流开始后修正首轮实际 runtimeBinding 时，同步更新同一 runId 槽位的 runtime。 */
export function syncPromptSuggestionRuntime(
  workspaceKey: string,
  conversationId: string,
  runId: string,
  runtime: string,
) {
  if (!workspaceKey || !conversationId || !runId || !runtime) return
  const key = keyOf({ workspaceKey, conversationId })
  const slot = useSlots.getState().get(key)
  if (!slot || slot.runId !== runId || slot.runtime === runtime) return
  abortRequest(slot)
  replace(key, {
    ...slot,
    runtime,
    suggestion: slot.suggestion === null ? null : undefined,
    loadingRequestId: undefined,
    manualOwner: undefined,
    manualNotice: undefined,
  })
}

export function deliverPromptSuggestion(event: AgentPromptSuggestion) {
  if (useSettingsStore.getState().settings.promptSuggestions === false) {
    logSuggestion('dropped', {
      reason: 'disabled',
      conversation: shortId(event.conversationId),
      run: shortId(event.runId),
    })
    return
  }
  const key = keyOf(event)
  const slot = useSlots.getState().get(key)
  if (!slot) {
    logSuggestion('dropped', {
      reason: 'slot-missing',
      conversation: shortId(event.conversationId),
      run: shortId(event.runId),
    })
    return
  }
  if (slot.runId !== event.runId) {
    logSuggestion('dropped', {
      reason: 'run-mismatch',
      conversation: shortId(event.conversationId),
      run: shortId(event.runId),
      expectedRun: shortId(slot.runId),
    })
    return
  }
  if (slot.suggestion === null) {
    logSuggestion('dropped', {
      reason: 'already-dismissed',
      conversation: shortId(event.conversationId),
      run: shortId(event.runId),
    })
    return
  }
  if (slot.suggestion !== undefined) {
    logSuggestion('dropped', {
      reason: 'already-received',
      conversation: shortId(event.conversationId),
      run: shortId(event.runId),
    })
    return
  }
  const parsed = savedPromptSuggestion.safeParse({
    workspaceKey: slot.workspaceKey,
    conversationId: slot.conversationId,
    runId: slot.runId,
    runtime: slot.runtime,
    suggestion: event.suggestion,
  })
  if (!parsed.success) {
    logSuggestion('dropped', {
      reason: 'invalid',
      conversation: shortId(event.conversationId),
      run: shortId(event.runId),
    })
    return
  }
  replace(key, {
    ...parsed.data,
    ...(slot.baselineMountIds ? { baselineMountIds: slot.baselineMountIds } : {}),
  })
  logSuggestion('cached', {
    conversation: shortId(event.conversationId),
    run: shortId(event.runId),
    runtime: slot.runtime,
  })
}

function abortRequest(slot?: Slot) {
  if (slot?.loadingRequestId)
    void window.cclinkStudio.agent.cancelPromptSuggestion(slot.loadingRequestId).catch(() => {})
}

function pending(turn: SuggestionTurn, id: string) {
  const slot = useSlots.getState().get(keyOf(turn))
  return slot?.runId === turn.runId && slot.runtime === turn.runtime && slot.loadingRequestId === id
    ? slot
    : undefined
}

export function cancelManualPromptSuggestion(turn: SuggestionTurn, owner?: symbol) {
  const key = keyOf(turn)
  const slot = useSlots.getState().get(key)
  if (
    !slot ||
    slot.runId !== turn.runId ||
    slot.runtime !== turn.runtime ||
    (owner && slot.manualOwner !== owner) ||
    (!slot.loadingRequestId && !slot.manualNotice)
  )
    return
  replace(key, {
    ...slot,
    loadingRequestId: undefined,
    manualOwner: undefined,
    manualNotice: undefined,
  })
  abortRequest(slot)
}

export function failManualPromptSuggestion(
  turn: SuggestionTurn,
  id: string,
  reason: Exclude<PromptSuggestionResult['status'], 'ok'>,
) {
  const slot = pending(turn, id)
  if (!slot) return
  const text =
    reason === 'empty' || reason === 'filtered'
      ? '暂无合适建议'
      : reason === 'unavailable' || reason === 'timeout'
        ? '建议生成失败，按 Tab 或 Enter 重试'
        : undefined
  replace(keyOf(turn), {
    ...slot,
    loadingRequestId: undefined,
    manualOwner: text ? slot.manualOwner : undefined,
    manualNotice: text ? { id, text } : undefined,
  })
}

export function deliverManualPromptSuggestion(
  turn: SuggestionTurn,
  id: string,
  suggestion: string,
) {
  const slot = pending(turn, id)
  if (!slot) return
  const parsed = savedPromptSuggestion.safeParse({ ...slot, suggestion })
  if (!parsed.success) return failManualPromptSuggestion(turn, id, 'filtered')
  replace(keyOf(turn), { ...parsed.data, baselineMountIds: slot.baselineMountIds })
}

export function startManualPromptSuggestion(
  source: SuggestionSource,
  owner: symbol,
  mounts: readonly string[],
): boolean {
  const { workspaceKey, conversationId, runId, runtime } = source
  const turn = { workspaceKey, conversationId, runId, runtime }
  const key = keyOf(turn)
  const slot = useSlots.getState().get(key)
  if (
    !source.completed ||
    !source.manualTurns ||
    useSettingsStore.getState().settings.promptSuggestions === false ||
    slot?.loadingRequestId ||
    (slot?.runId === runId && slot.runtime === runtime && slot.suggestion)
  )
    return false
  const expectedRuntime = localModelRuntimeKeySchema.safeParse(runtime)
  if (!expectedRuntime.success) return false
  const recentTurns = source.manualTurns()
  if (!recentTurns?.length) return false
  const requestId = crypto.randomUUID()
  // A manual request permanently closes the automatic delivery window for this turn.
  replace(key, {
    ...turn,
    suggestion: null,
    loadingRequestId: requestId,
    manualOwner: owner,
    baselineMountIds: new Set(mounts),
  })
  void window.cclinkStudio.agent
    .requestPromptSuggestion({
      workspaceKey,
      conversationId,
      runId,
      requestId,
      recentTurns,
      expectedRuntime: expectedRuntime.data,
      ...(source.modelId !== undefined ? { modelId: source.modelId } : {}),
    })
    .then((result) => {
      if (result.status === 'ok') deliverManualPromptSuggestion(turn, requestId, result.suggestion)
      else failManualPromptSuggestion(turn, requestId, result.status)
    })
    .catch(() => failManualPromptSuggestion(turn, requestId, 'unavailable'))
  return true
}

export function usePromptSuggestion(
  source: SuggestionSource | undefined,
  { hidden, persistentMountIds }: PromptSuggestionState,
) {
  const { conversationId, workspaceKey, runId, runtime, completed } = source ?? {}
  const persistentMountSig = persistentMountIds?.join('\0') ?? ''
  const key = source && keyOf(source)
  const slot = useSlots((slots) => (key ? slots.get(key) : undefined))

  const owner = useRef(Symbol('manual suggestion'))
  const cancel = useCallback(
    (onlyOwner = false) => {
      if (workspaceKey && conversationId && runId && runtime)
        cancelManualPromptSuggestion(
          { workspaceKey, conversationId, runId, runtime },
          onlyOwner ? owner.current : undefined,
        )
    },
    [workspaceKey, conversationId, runId, runtime],
  )
  useLayoutEffect(() => () => cancel(true), [cancel, source?.modelId])
  const noticeId = slot?.manualNotice?.id
  useLayoutEffect(() => {
    if (!noticeId || !key || slot?.manualOwner !== owner.current) return
    const timer = setTimeout(() => {
      if (useSlots.getState().get(key)?.manualNotice?.id === noticeId) cancel(true)
    }, 2500)
    return () => clearTimeout(timer)
  }, [key, noticeId, slot?.manualOwner, cancel])
  const canManual = Boolean(source?.manualTurns)
  useLayoutEffect(() => {
    if (hidden || !canManual) cancel(true)
  }, [hidden, canManual, cancel])

  const dismiss = useCallback(
    (reason: 'user' | 'mount-added' = 'user') => {
      if (!key) return
      cancel()
      const current = useSlots.getState().get(key)
      if (
        current &&
        current.runId === runId &&
        current.runtime === runtime &&
        current.suggestion !== null
      ) {
        replace(key, { ...current, suggestion: null })
        logSuggestion('dismissed', {
          reason,
          conversation: shortId(conversationId),
          run: shortId(runId),
          runtime,
        })
      }
    },
    [key, conversationId, runId, runtime, cancel],
  )

  useLayoutEffect(() => {
    if (!key || !conversationId || !workspaceKey || !runId || !runtime) return
    const mounts = persistentMountSig ? persistentMountSig.split('\0') : []
    const current = useSlots.getState().get(key)
    if (!current || current.runId !== runId || current.runtime !== runtime) {
      if (!completed) {
        abortRequest(current)
        replace(key, {
          conversationId,
          workspaceKey,
          runId,
          runtime,
          baselineMountIds: new Set(mounts),
        })
      } else if (current && current.runId === runId && current.runtime !== runtime) {
        // 同一轮切换了运行环境：清除旧预览。注意当 current.runId !== runId 时，
        // 绝不能由显示旧轮次的视图误删全局已登记的新轮次槽位。
        abortRequest(current)
        replace(key)
      }
    }
    const active = useSlots.getState().get(key)
    if (!active || active.runId !== runId || active.runtime !== runtime) return
    let mountAdded = false
    if (active.baselineMountIds === undefined) {
      replace(key, { ...active, baselineMountIds: new Set(mounts) })
    } else {
      mountAdded = mounts.some((id) => !active.baselineMountIds!.has(id))
      if (!mountAdded && mounts.length < active.baselineMountIds.size) {
        const nextBaseline = new Set(mounts.filter((id) => active.baselineMountIds!.has(id)))
        if (nextBaseline.size !== active.baselineMountIds.size) {
          replace(key, { ...active, baselineMountIds: nextBaseline })
        }
      }
    }
    if (mountAdded) dismiss('mount-added')
  }, [key, conversationId, workspaceKey, runId, runtime, completed, persistentMountSig, dismiss])

  const recordAccepted = useCallback(() => {
    logSuggestion('accepted', {
      conversation: shortId(conversationId),
      run: shortId(runId),
      runtime,
    })
  }, [conversationId, runId, runtime])
  const eligible = !hidden && slot && slot.runId === runId && slot.runtime === runtime
  const visible = completed && eligible
  const requestManualSuggestion = useCallback(() => {
    if (!source || hidden) return false
    return startManualPromptSuggestion(
      source,
      owner.current,
      persistentMountSig ? persistentMountSig.split('\0') : [],
    )
  }, [source, hidden, persistentMountSig])
  return {
    text: visible ? (slot?.suggestion ?? undefined) : undefined,
    awaitingAutomatic: eligible && slot.suggestion === undefined,
    recordAccepted,
    waiting: visible && Boolean(slot?.loadingRequestId),
    notice: visible ? slot?.manualNotice?.text : undefined,
    requestManualSuggestion,
    cancelManualSuggestion: cancel,
    dismiss,
  }
}
