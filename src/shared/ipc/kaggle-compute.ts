import { z } from 'zod'
import { kaggleRequest, type KaggleRequest, type KaggleResponse } from '../kaggle-compute'
import { defineIpcInvoke } from './contract'

export const kaggleIpc = {
  request: defineIpcInvoke<[KaggleRequest], KaggleResponse>('kaggle-compute:request', (args) =>
    z.tuple([kaggleRequest]).parse(args),
  ),
}
export const kaggleIpcEvents = { changed: 'kaggle-compute:changed' } as const
export interface KaggleApi {
  request(input: KaggleRequest): Promise<KaggleResponse>
  onChanged(callback: () => void): () => void
}
