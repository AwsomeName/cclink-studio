import { defineIpcCall } from './contract'

export type PairAction =
  | { action: 'status' | 'invite' | 'cancel' | 'choose' | 'copy' }
  | { action: 'connect'; code: string }
  | { action: 'approve'; id: string; remember: boolean }
  | { action: 'remove' | 'reconnect' | 'askAI' | 'allowAI' | 'denyAI'; id: string }

export interface PairedDevice {
  id: string
  name: string
  incoming: boolean
  root: string
  remember: boolean
  online: boolean
  ai: 'off' | 'requested' | 'enabled'
}
export interface PairState {
  name: string
  invite?: { code: string; expires: number; folder?: string }
  pending?: { id: string; name: string; match: string }
  searching?: boolean
  connected?: string
  message?: string
  devices: PairedDevice[]
}
export type PairResult = { state: PairState; error?: string }
export const studioPairingIpc = {
  manage: defineIpcCall<[PairAction], PairResult>('studio-pairing:manage'),
}

export const studioPairingIpcEvents = { devicesChanged: 'studio-pairing:devices-changed' } as const
