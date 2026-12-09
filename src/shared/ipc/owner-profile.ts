import { botSettingChange, type BotSettingChange } from '../owner/overrides'
import type { HomeLocation } from '../owner/affair'
import { z } from 'zod'
import {
  MAX_DESCRIPTION_BYTES,
  type OwnerDescriptionSnapshot,
  type OwnerDescriptionSaveResult,
  ownerProfileInput,
  ownerCreateInput,
  type OwnerCreateInput,
  type OwnerProfile,
  type OwnerProfileInput,
  type OwnerProfileList,
  type DeletedOwner,
  type OwnerDeletion,
} from '../owner/profile'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'

export type OwnerSandboxStatus = 'available' | 'unavailable' | 'non-macos'

const id = z.string().uuid()
export const ownerProfileIpc = {
  delete: defineIpcInvoke<[string, boolean], OwnerDeletion>('owner-profile:delete', (args) =>
    z.tuple([id, z.boolean()]).parse(args),
  ),
  resolveBlocker: defineIpcInvoke<[string, string, number, string | null], void>(
    'owner-profile:resolve-blocker',
    (args) => z.tuple([id, id, z.number().int().positive().safe(), id.nullable()]).parse(args),
  ),
  deleted: defineNoArgsIpc<DeletedOwner[]>('owner-profile:deleted'),
  restore: defineIpcInvoke<[string], void>('owner-profile:restore', (args) =>
    z.tuple([id]).parse(args),
  ),
  deskRuntime: defineIpcInvoke<[string], import('./owner-preferences').DeskSlot>(
    'owner-profile:desk-runtime',
    (args) => z.tuple([id]).parse(args),
  ),
  sandboxStatus: defineIpcInvoke<[], OwnerSandboxStatus>('owner-profile:sandbox-status', (args) =>
    z.tuple([]).parse(args),
  ),
  list: defineNoArgsIpc<OwnerProfileList>('owner-profile:list'),
  locateHomes: defineNoArgsIpc<Record<string, HomeLocation>>('owner-profile:locate-homes'),
  deskPath: defineIpcInvoke<[string], string>('owner-profile:desk-path', (args) =>
    z.tuple([id]).parse(args),
  ),
  create: defineIpcInvoke<
    [OwnerCreateInput],
    OwnerProfile | { code: 'REMOTE_BOT_NOT_YET_SUPPORTED'; error: string }
  >('owner-profile:create', (args) => z.tuple([ownerCreateInput]).parse(args)),
  update: defineIpcInvoke<[string, OwnerProfileInput], OwnerProfile>(
    'owner-profile:update',
    (args) => z.tuple([id, ownerProfileInput]).parse(args),
  ),
  setSetting: defineIpcInvoke<[string, BotSettingChange], OwnerProfile>(
    'owner-profile:set-setting',
    (args) => z.tuple([id, botSettingChange]).parse(args),
  ),
  setStatus: defineIpcInvoke<[string, 'active' | 'disabled'], OwnerProfile>(
    'owner-profile:set-status',
    (args) => z.tuple([id, z.enum(['active', 'disabled'])]).parse(args),
  ),
  /** Opens the Owner's 描述.md folder in Finder. */
  reveal: defineIpcInvoke<[string], void>('owner-profile:reveal', (args) =>
    z.tuple([id]).parse(args),
  ),
  /** Reads 描述.md as the user may have edited it. */
  description: defineIpcInvoke<[string], string>('owner-profile:description', (args) =>
    z.tuple([id]).parse(args),
  ),
  descriptionSnapshot: defineIpcInvoke<[string], OwnerDescriptionSnapshot>(
    'owner-profile:description-snapshot',
    (args) => z.tuple([id]).parse(args),
  ),
  saveDescription: defineIpcInvoke<[string, string, string], OwnerDescriptionSaveResult>(
    'owner-profile:save-description',
    (args) =>
      z
        .tuple([
          id,
          z
            .string()
            .max(MAX_DESCRIPTION_BYTES)
            .refine(
              (s) =>
                s.length <= MAX_DESCRIPTION_BYTES &&
                new TextEncoder().encode(s).length <= MAX_DESCRIPTION_BYTES,
              '描述文件过大（上限 64 KB）',
            ),
          z
            .string()
            .length(64)
            .regex(/^[0-9a-f]{64}$/),
        ])
        .parse(args),
  ),
}

export const ownerProfileIpcEvents = { changed: 'owner-profile:changed' } as const
export const parseOwnerProfileChanged = (value: unknown) => id.safeParse(value).data
