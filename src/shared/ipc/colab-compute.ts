import { z } from 'zod'
import {
  colabCreate,
  colabId,
  colabPolicy,
  auditId,
  stopAll,
  type ColabSnapshot,
} from '../colab-compute'
import { defineIpcInvoke } from './contract'

export const colabRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('snapshot') }),
  z.strictObject({ action: z.literal('refresh') }),
  z.strictObject({ action: z.literal('policy'), policy: colabPolicy }),
  z.strictObject({ action: z.literal('retry'), id: auditId }),
  z.strictObject({ action: z.literal('stop'), endpoint: colabId }),
  colabCreate,
  stopAll,
])
export type ColabRequest = z.infer<typeof colabRequest>
export type ColabResponse =
  | { ok: true; snapshot: ColabSnapshot }
  | { ok: false; error: string; code: string; snapshot: ColabSnapshot }
export const colabIpc = {
  request: defineIpcInvoke<[ColabRequest], ColabResponse>('colab-compute:request', (args) =>
    z.tuple([colabRequest]).parse(args),
  ),
}
export const colabIpcEvents = { changed: 'colab-compute:changed' } as const
export interface ColabApi {
  request(input: ColabRequest): Promise<ColabResponse>
  onChanged(callback: () => void): () => void
}
