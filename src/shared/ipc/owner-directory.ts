import { z } from 'zod'
import { affair, type Affair } from '../owner/affair'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'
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
