import { z } from 'zod'
import { modalRequest, type ModalRequest, type ModalResponse } from '../modal-compute'
import { defineIpcInvoke } from './contract'

export const modalIpc = {
  request: defineIpcInvoke<[ModalRequest], ModalResponse>('modal-compute:request', (args) =>
    z.tuple([modalRequest]).parse(args),
  ),
}
export const modalIpcEvents = { changed: 'modal-compute:changed' } as const
export interface ModalApi {
  request(input: ModalRequest): Promise<ModalResponse>
  onChanged(callback: () => void): () => void
}
