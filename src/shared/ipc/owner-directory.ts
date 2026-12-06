import { z } from 'zod'
import {
  affair,
  workspaceHome,
  type Affair,
  type HomeLocation,
  type WorkspaceHome,
} from '../owner/affair'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'
import {
  ownerSlot,
  ownerWorkTypes,
  type OwnerSlotId,
  type OwnerWorkType,
} from './owner-preferences'
const id = z.string().uuid()
export const ownerDirectoryIpc = {
  list: defineNoArgsIpc<{ items: Affair[]; errors: string[] }>('owner-directory:list'),
  /** One affair as saved; the renderer fetches it when the main process changed it. */
  get: defineIpcInvoke<[string], Affair>('owner-directory:get', (args) =>
    z.tuple([id]).parse(args),
  ),
  save: defineIpcInvoke<[Affair, number], Affair>('owner-directory:save', (args) =>
    z.tuple([affair, z.number().int().nonnegative()]).parse(args),
  ),
  confirm: defineIpcInvoke<[string, number], Affair>('owner-directory:confirm', (args) =>
    z.tuple([id, z.number().int().positive()]).parse(args),
  ),
  amend: defineIpcInvoke<[string, number], Affair>('owner-directory:amend', (args) =>
    z.tuple([id, z.number().int().positive()]).parse(args),
  ),
  upgrade: defineIpcInvoke<[string, number], Affair>('owner-directory:upgrade', (args) =>
    z.tuple([id, z.number().int().positive()]).parse(args),
  ),
  assign: defineIpcInvoke<[string, string, number], Affair>('owner-directory:assign', (args) =>
    z.tuple([id, id, z.number().int().positive()]).parse(args),
  ),
  /** reason: pause the Owner on this affair; null: resume. Pausing stops runs in flight. */
  setPaused: defineIpcInvoke<[string, string | null], Affair>(
    'owner-directory:set-paused',
    (args) => z.tuple([id, z.string().trim().min(1).max(200).nullable()]).parse(args),
  ),
  /**
   * Moves the affair to another home (ADR 0042). A user action like pausing: it applies to the
   * latest saved version, so it also works while the affair is being advanced. It changes nothing
   * but where the affair shows up.
   */
  setHome: defineIpcInvoke<[string, WorkspaceHome], Affair>('owner-directory:set-home', (args) =>
    z.tuple([id, workspaceHome]).parse(args),
  ),
  /** Pins (slot) or clears (null) the slot one work type of the affair uses (ADR 0043 §3). */
  setAgentPin: defineIpcInvoke<[string, OwnerWorkType, OwnerSlotId | null], Affair>(
    'owner-directory:set-agent-pin',
    (args) => z.tuple([id, z.enum(ownerWorkTypes), ownerSlot.nullable()]).parse(args),
  ),
  /** Where each affair's home is now, checked on disk by the main process. Keyed by affair id. */
  locateHomes: defineNoArgsIpc<Record<string, HomeLocation>>('owner-directory:locate-homes'),
  retry: defineIpcInvoke<[string], Affair>('owner-directory:retry', (args) =>
    z.tuple([id]).parse(args),
  ),
  reveal: defineIpcInvoke<[string], void>('owner-directory:reveal', (args) =>
    z.tuple([id]).parse(args),
  ),
  preview: defineIpcInvoke<[string, string], string>('owner-directory:preview', (args) =>
    z.tuple([id, z.string().min(1).max(240)]).parse(args),
  ),
}

/** Main → renderer: an affair record changed outside the renderer (for example paused by a guard). */
export const ownerDirectoryIpcEvents = {
  changed: 'owner-directory:changed',
} as const

export function parseOwnerDirectoryChangedEvent(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : null
}
