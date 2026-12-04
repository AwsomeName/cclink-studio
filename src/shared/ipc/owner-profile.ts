import { z } from 'zod'
import {
  ownerProfileInput,
  type OwnerProfile,
  type OwnerProfileInput,
  type OwnerProfileList,
} from '../owner/profile'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'

const id = z.string().uuid()
export const ownerProfileIpc = {
  list: defineNoArgsIpc<OwnerProfileList>('owner-profile:list'),
  create: defineIpcInvoke<[OwnerProfileInput], OwnerProfile>('owner-profile:create', (args) =>
    z.tuple([ownerProfileInput]).parse(args),
  ),
  update: defineIpcInvoke<[string, OwnerProfileInput], OwnerProfile>(
    'owner-profile:update',
    (args) => z.tuple([id, ownerProfileInput]).parse(args),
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
}
