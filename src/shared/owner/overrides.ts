import { z } from 'zod'
import {
  OWNER_SLOT_NEEDS_STUDIO_TOOLS,
  ownerSlot,
  deskSlot,
  ownerSlotKind,
  type OwnerPreferencesView,
  type OwnerWorkType,
} from '../ipc/owner-preferences'
import { projectSubdir } from './desk-revision'

const localSlot = ownerSlot.refine((slot) => !!ownerSlotKind(slot), OWNER_SLOT_NEEDS_STUDIO_TOOLS)
const backups = z
  .array(localSlot)
  .max(7)
  .refine((slots) => new Set(slots).size === slots.length)
export const deskRuntimeBinding = (slot: z.infer<typeof deskSlot>) =>
  slot === 'local/claude-code' ? { kind: 'claude-code' as const } : { kind: 'codex' as const }
export const runtimeOverride = z
  .object({
    desk: deskSlot,
    coordinateFirst: localSlot,
    coordinateBackups: backups,
    coordinateFixed: z.boolean(),
    researchFirst: localSlot,
    researchBackups: backups,
    researchFixed: z.boolean(),
  })
  .partial()
  .strict()
const affairOverrideFields = z
  .object({
    webLimit: z.number().int().min(1).max(200),
    github: z.boolean(),
    docs: z.boolean(),
    thirdParty: z.boolean(),
    writableSubdirs: z
      .array(projectSubdir)
      .max(16)
      .refine((dirs) => new Set(dirs).size === dirs.length),
  })
  .partial()
  .strict()
/** Profiles from before ADR 0051 may carry `saveSubdir`; affairs now live in their project. */
export const affairOverride = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || !('saveSubdir' in value)) return value
  const { saveSubdir: _dropped, ...rest } = value as Record<string, unknown>
  return rest
}, affairOverrideFields)

export const botSettings = z.object({
  runtimeOverride: runtimeOverride.optional(),
  affairOverride: affairOverride.optional(),
  doNotDisturb: z.boolean().optional(),
  confirmAfterExternalRead: z.boolean().optional(),
})
export type BotSettings = z.infer<typeof botSettings>

// A command changes one field under the profile writer's lock. Null restores inheritance.
function field<K extends string, V extends z.ZodType>(key: K, value: V) {
  return z.object({ key: z.literal(key), value: value.nullable() }).strict()
}
const rt = runtimeOverride.shape
const af = affairOverrideFields.shape
export const botSettingChange = z.discriminatedUnion('key', [
  field('desk', rt.desk.unwrap()),
  field('coordinateFirst', localSlot),
  field('coordinateBackups', backups),
  field('coordinateFixed', z.boolean()),
  field('researchFirst', localSlot),
  field('researchBackups', backups),
  field('researchFixed', z.boolean()),
  field('webLimit', af.webLimit.unwrap()),
  field('github', z.boolean()),
  field('docs', z.boolean()),
  field('thirdParty', z.boolean()),
  field('writableSubdirs', af.writableSubdirs.unwrap()),
  field('doNotDisturb', z.boolean()),
  field('confirmAfterExternalRead', z.boolean()),
])
export type BotSettingChange = z.infer<typeof botSettingChange>

export function changeBotSetting(current: BotSettings, change: BotSettingChange): BotSettings {
  const { key, value } = change
  if (key === 'doNotDisturb' || key === 'confirmAfterExternalRead')
    return { [key]: value ?? undefined }
  const group = Object.hasOwn(rt, key) ? 'runtimeOverride' : 'affairOverride'
  const fields: Record<string, unknown> = { ...current[group] }
  if (value === null) delete fields[key]
  else fields[key] = value
  if (group === 'runtimeOverride') {
    const next = runtimeOverride.parse(fields)
    for (const type of ['coordinate', 'research'] as const) {
      const first = next[`${type}First`]
      if (first && next[`${type}Backups`]?.includes(first))
        throw Error('首选与备选算力位不能重复，请先调整备选')
    }
  }
  return { [group]: Object.keys(fields).length ? fields : undefined }
}

export function effectiveWorkRuntime(
  type: OwnerWorkType,
  global: { slots: string[]; fixed: boolean },
  override?: BotSettings['runtimeOverride'],
) {
  const first = override?.[`${type}First`] ?? global.slots[0]
  const rest = override?.[`${type}Backups`] ?? global.slots.slice(1)
  return {
    slots: [first, ...rest.filter((slot) => slot !== first)],
    fixed: override?.[`${type}Fixed`] ?? global.fixed,
  }
}

export function planningDefaults(
  global: Pick<OwnerPreferencesView, 'webLimit' | 'sources'>,
  override?: BotSettings['affairOverride'],
) {
  return {
    webLimit: override?.webLimit ?? global.webLimit,
    sources: {
      github: override?.github ?? global.sources.github,
      docs: override?.docs ?? global.sources.docs,
      thirdParty: override?.thirdParty ?? global.sources.thirdParty,
    },
  }
}
