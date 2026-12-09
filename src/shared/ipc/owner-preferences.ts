import { z } from 'zod'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'

// Owner preferences only choose defaults. They never grant a read permission:
// a registered reference directory becomes readable only after it is granted to one affair.
export type OwnerRootPurpose = 'reference' | 'output'
export type OwnerRoot = {
  id: string
  purpose: OwnerRootPurpose
  label: string
  path: string
  registeredAt: number
  /** Affairs that currently hold a read-only grant on this same directory. */
  grantedAffairs: number
  error?: string
}
export type OwnerSourcePreferences = { github: boolean; docs: boolean; thirdParty: boolean }
export type OwnerReminders = { topbarCount: boolean }
/** Local runtimes Owner can route steps to; agy runs text-only over ACP (ADR 0030). */
export const ownerRuntimeKinds = ['claude-code', 'codex', 'agy'] as const
export type OwnerRuntimeKind = (typeof ownerRuntimeKinds)[number]
/** Work types that pick a runtime today: coordinate = Owner itself, research = execution sessions. */
export const ownerWorkTypes = ['coordinate', 'research'] as const
export type OwnerWorkType = (typeof ownerWorkTypes)[number]
/**
 * A compute slot (ADR 0043): one runtime on one node of the compute-slot board, written
 * `<nodeId>/<runtimeId>`. Bot work types order slots, not runtime kinds.
 */
export type OwnerSlotId = string
export const ownerSlotId = (nodeId: string, runtimeId: string): OwnerSlotId =>
  nodeId + '/' + runtimeId
/** This computer's slots Studio runs itself; the only ones Bot can use in v1 (ADR 0043 §4). */
export const OWNER_LOCAL_SLOTS: Record<OwnerRuntimeKind, OwnerSlotId> = {
  codex: 'local/codex',
  'claude-code': 'local/claude-code',
  agy: 'local/antigravity',
}
export const ownerLocalSlots = ownerRuntimeKinds.map((k) => OWNER_LOCAL_SLOTS[k])
export const OWNER_SLOT_NEEDS_STUDIO_TOOLS =
  '该算力位需要 Studio 工具，经 CodexHost 等外部宿主执行暂不支持'
/** The local runtime a slot runs on, or null for slots Studio cannot dispatch Bot work to. */
export function ownerSlotKind(slot: OwnerSlotId): OwnerRuntimeKind | null {
  return ownerRuntimeKinds.find((k) => OWNER_LOCAL_SLOTS[k] === slot) ?? null
}
export const ownerSlot = z
  .string()
  .regex(/^[A-Za-z0-9:._-]{1,120}\/[A-Za-z0-9:._-]{1,80}$/, '无效的算力位')
/** Older preference files stored runtime kinds; they read as this computer's slots. */
const ownerSlotEntry = z.union([
  z.enum(ownerRuntimeKinds).transform((k) => OWNER_LOCAL_SLOTS[k]),
  ownerSlot,
])
export type OwnerRuntimeOrder = Record<OwnerWorkType, OwnerSlotId[]>
/** Fixed: use only the first slot and stop instead of falling back (ADR 0043 §2). */
export type OwnerRuntimeFixed = Record<OwnerWorkType, boolean>
export const DEFAULT_WEB_LIMIT = 20
export const defaultRuntimeOrder = (): OwnerRuntimeOrder => ({
  coordinate: [OWNER_LOCAL_SLOTS['claude-code'], OWNER_LOCAL_SLOTS.codex],
  research: [OWNER_LOCAL_SLOTS.codex, OWNER_LOCAL_SLOTS['claude-code']],
})
export const defaultRuntimeFixed = (): OwnerRuntimeFixed => ({
  coordinate: false,
  research: false,
})
const runtimeList = z
  .array(ownerSlotEntry)
  .min(1)
  .max(8)
  .refine((l) => new Set(l).size === l.length, '算力位不能重复')
export const ownerRuntimeOrder = z
  .object({ coordinate: runtimeList, research: runtimeList })
  .strict()
export const ownerRuntimeFixed = z
  .object({ coordinate: z.boolean(), research: z.boolean() })
  .strict()
export const deskSlot = z.enum(['local/codex', 'local/claude-code'])
export type DeskSlot = z.infer<typeof deskSlot>
export const DEFAULT_DESK_SLOT: DeskSlot = 'local/codex'

export type OwnerPreferencesView = {
  deskSlot: DeskSlot
  roots: OwnerRoot[]
  defaultParentId: string | null
  /** The folder new affairs will actually be created in, or why it is unavailable. */
  saveLocation: { path: string; custom: boolean; error?: string }
  sources: OwnerSourcePreferences
  reminders: OwnerReminders
  runtimes: OwnerRuntimeOrder
  runtimeFixed: OwnerRuntimeFixed
  /** Default public-web call cap written into each new agreement. */
  webLimit: number
}
export const ownerPreferenceUpdate = z
  .object({
    deskSlot: deskSlot.optional(),
    sources: z
      .object({ github: z.boolean(), docs: z.boolean(), thirdParty: z.boolean() })
      .strict()
      .optional(),
    reminders: z.object({ topbarCount: z.boolean() }).strict().optional(),
    runtimes: ownerRuntimeOrder.optional(),
    runtimeFixed: ownerRuntimeFixed.optional(),
    webLimit: z.number().int().min(1).max(200).optional(),
  })
  .strict()
export type OwnerPreferenceUpdate = z.infer<typeof ownerPreferenceUpdate>

const rootId = z.string().uuid()
export const ownerPreferencesIpc = {
  get: defineNoArgsIpc<OwnerPreferencesView>('owner-preferences:get'),
  register: defineIpcInvoke<[OwnerRootPurpose], OwnerPreferencesView | null>(
    'owner-preferences:register',
    (args) => z.tuple([z.enum(['reference', 'output'])]).parse(args),
  ),
  remove: defineIpcInvoke<[string], OwnerPreferencesView>('owner-preferences:remove', (args) =>
    z.tuple([rootId]).parse(args),
  ),
  setDefaultParent: defineIpcInvoke<[string | null], OwnerPreferencesView>(
    'owner-preferences:set-default-parent',
    (args) => z.tuple([rootId.nullable()]).parse(args),
  ),
  update: defineIpcInvoke<[OwnerPreferenceUpdate], OwnerPreferencesView>(
    'owner-preferences:update',
    (args) => z.tuple([ownerPreferenceUpdate]).parse(args),
  ),
}
