import { useCallback, useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { AgentPromptSuggestion } from '@shared/agent-protocol'
import { savedPromptSuggestion } from '@shared/prompt-suggestion'
import { useSettingsStore } from '../../stores/settings-store'

export type SuggestionTurn = Pick<
  AgentPromptSuggestion,
  'workspaceKey' | 'conversationId' | 'runId'
> & {
  runtime: string
}
export type SuggestionSource = SuggestionTurn & { completed: boolean }

export interface PromptSuggestionState {
  /** 仅隐藏，不丢弃槽位（如审批、提问、压缩、停止中、直接发送中、图片导入中、队列存在/暂停、临时不可用）。 */
  hidden?: boolean
  /** 用户主动冲突动作或待发送草稿/图片/临时附件，永久丢弃本轮建议及在途结果。 */
  interrupted?: boolean
  /** 本轮持久挂载（mountedSkills 与非瞬态 mountedResources）标识；仅相对基线新增时触发丢弃。 */
  persistentMountIds?: readonly string[]
}

// Only the preview is durable. Waiting (undefined), dismissed (null), and
// baselineMountIds are process-local so history alone can never open a new delivery window.
type Slot = SuggestionTurn & {
  suggestion?: string | null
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
  if (slots.size > limit) slots.delete(slots.keys().next().value!)
  useSlots.setState(slots, true)
}

let lastSavedJson: string | null = null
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
  if (useSettingsStore.getState().settings.promptSuggestions === false)
    useSlots.setState(new Map(), true)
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
  replace(key, { ...slot, runtime })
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

export function usePromptSuggestion(
  source: SuggestionSource | undefined,
  state: PromptSuggestionState | boolean,
) {
  const { conversationId, workspaceKey, runId, runtime, completed } = source ?? {}
  const hidden = typeof state === 'boolean' ? false : Boolean(state.hidden)
  const interrupted = typeof state === 'boolean' ? state : Boolean(state.interrupted)
  const persistentMountIds = typeof state === 'boolean' ? undefined : state.persistentMountIds
  const persistentMountSig = persistentMountIds?.join('\0') ?? ''
  const key = source && keyOf(source)
  const slot = useSlots((slots) => (key ? slots.get(key) : undefined))

  const dismiss = useCallback(
    (reason?: unknown) => {
      if (!key) return
      const current = useSlots.getState().get(key)
      if (
        current &&
        current.runId === runId &&
        current.runtime === runtime &&
        current.suggestion !== null
      ) {
        const label = typeof reason === 'string' && reason ? reason : 'user'
        replace(key, { ...current, suggestion: null })
        logSuggestion(label === 'accepted' ? 'accepted' : 'dismissed', {
          reason: label,
          conversation: shortId(conversationId),
          run: shortId(runId),
          runtime,
        })
      }
    },
    [key, conversationId, runId, runtime],
  )

  useLayoutEffect(() => {
    if (!key || !conversationId || !workspaceKey || !runId || !runtime) return
    const mounts = persistentMountSig ? persistentMountSig.split('\0') : []
    const current = useSlots.getState().get(key)
    if (!current || current.runId !== runId || current.runtime !== runtime) {
      if (!completed) {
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
    if (interrupted) dismiss('interrupted')
    else if (mountAdded) dismiss('mount-added')
  }, [
    key,
    conversationId,
    workspaceKey,
    runId,
    runtime,
    completed,
    interrupted,
    persistentMountSig,
    dismiss,
  ])

  return {
    text:
      completed &&
      !hidden &&
      !interrupted &&
      slot &&
      slot.runId === runId &&
      slot.runtime === runtime
        ? (slot.suggestion ?? undefined)
        : undefined,
    dismiss,
  }
}
