import { z } from 'zod'
import {
  memoryProposal,
  type MemoryTidyPlan,
  type MemoryEntry,
  type MemoryInjection,
  type MemoryProposal,
} from '../owner/memory'
import { defineIpcInvoke } from './contract'

const ownerId = z.string().uuid()
const entryId = z.string().regex(/^M-\d{1,6}$/)
export const ownerMemoryIpc = {
  addRule: defineIpcInvoke<[string, string], MemoryEntry>('owner-memory:add-rule', (args) =>
    z.tuple([ownerId, memoryProposal.shape.text]).parse(args),
  ),
  tidy: defineIpcInvoke<[string], MemoryTidyPlan>('owner-memory:tidy', (args) =>
    z.tuple([ownerId]).parse(args),
  ),
  decideTidy: defineIpcInvoke<[string, string, string[], boolean], void>(
    'owner-memory:decide-tidy',
    (args) =>
      z
        .tuple([ownerId, z.string().uuid(), z.array(entryId).min(1).max(2000), z.boolean()])
        .parse(args),
  ),
  list: defineIpcInvoke<[string], MemoryEntry[]>('owner-memory:list', (args) =>
    z.tuple([ownerId]).parse(args),
  ),
  propose: defineIpcInvoke<[string, MemoryProposal], MemoryEntry>('owner-memory:propose', (args) =>
    z.tuple([ownerId, memoryProposal]).parse(args),
  ),
  confirm: defineIpcInvoke<[string, string, string | null], MemoryEntry>(
    'owner-memory:confirm',
    (args) => z.tuple([ownerId, entryId, z.string().max(300).nullable()]).parse(args),
  ),
  remove: defineIpcInvoke<[string, string], void>('owner-memory:remove', (args) =>
    z.tuple([ownerId, entryId]).parse(args),
  ),
  inject: defineIpcInvoke<[string, string], MemoryInjection>('owner-memory:inject', (args) =>
    z.tuple([ownerId, z.string().max(4000)]).parse(args),
  ),
}

export const ownerMemoryIpcEvents = { changed: 'owner-memory:changed' } as const
export const parseMemoryOwnerId = (value: unknown) => ownerId.safeParse(value).data
