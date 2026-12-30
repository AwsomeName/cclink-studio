import { z } from 'zod'

import { isWindowsPlatform } from './windows-platform'

// Internal text tasks (daily reports and rollups) keep their existing engine set.
export const textSlots = ['codex', 'claude-local', 'agy', 'claude-code'] as const
export type TextSlot = (typeof textSlots)[number]
export const localSlots = [...textSlots, 'opencode'] as const
export const hostSlots = ['codex', 'claude-code', 'antigravity'] as const
export type LocalSlot = (typeof localSlots)[number]
export type HostSlot = (typeof hostSlots)[number]

export function normalizeOrder<T extends string>(
  slots: readonly T[],
  saved?: readonly string[],
): T[] {
  return [
    ...new Set([
      ...(saved ?? []).filter((id): id is T => slots.some((slot) => slot === id)),
      ...slots,
    ]),
  ]
}

const orderSchema = <T extends [string, ...string[]]>(slots: T) =>
  z
    .array(z.enum(slots))
    .max(slots.length)
    .transform((ids) => normalizeOrder(slots, ids))

export const runtimeOrdersSchema = z
  .object({
    local: orderSchema([...localSlots]).optional(),
    hosts: z.record(z.string().min(1).max(256), orderSchema([...hostSlots])).optional(),
  })
  .strict()
export type RuntimeOrders = z.infer<typeof runtimeOrdersSchema>

export function localOrder(saved?: RuntimeOrders) {
  const preferred = !saved?.local && isWindowsPlatform() ? ['opencode'] : saved?.local
  return normalizeOrder(localSlots, preferred)
}
export function textOrder(saved?: RuntimeOrders) {
  return normalizeOrder(textSlots, saved?.local)
}
export function hostOrder(saved: RuntimeOrders | undefined, machineId: string) {
  return normalizeOrder(hostSlots, saved?.hosts?.[machineId])
}

/** Only permute the visible, sortable subset. Hidden slots keep their position. */
export function moveSlot<T extends string>(order: T[], visible: T[], from: T, to: number): T[] {
  const items = order.filter((id) => visible.includes(id))
  const index = items.indexOf(from)
  if (index < 0 || to < 0 || to >= items.length || index === to) return order
  items.splice(to, 0, ...items.splice(index, 1))
  let i = 0
  return order.map((id) => (visible.includes(id) ? items[i++] : id))
}

export function firstAvailable<T extends string>(
  order: readonly T[],
  reason: (id: T) => string | undefined,
) {
  const first = order[0]
  const selected = order.find((id) => !reason(id))
  return { first, selected, reason: reason(first) }
}
