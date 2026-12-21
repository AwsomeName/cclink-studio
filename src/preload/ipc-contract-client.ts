import { ipcRenderer } from 'electron'
import type { IpcInvokeDefinition } from '../shared/ipc/contract'

// This window's last receipt, never a source of authority.
let generation: number | undefined
export function acceptWorkspaceReceipt(value: number) {
  if (generation === undefined || generation < value) generation = value
}

export function invokeIpcContract<Args extends unknown[], Result>(
  contract: IpcInvokeDefinition<Args, Result>,
  ...args: Args
): Promise<Result> {
  if (contract.foreground) return ipcRenderer.invoke(contract.channel, generation, ...args)
  return ipcRenderer.invoke(contract.channel, ...args)
}
