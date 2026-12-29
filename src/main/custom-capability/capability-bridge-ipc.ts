import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import {
  bridgeRequest,
  capabilityInvoke,
  CapabilityError,
  errorMessages,
  selectionSchema,
  type BridgeCode,
  type BridgeRequest,
  type BridgeResponse,
  type CapabilityState,
  type Slot,
  type BridgeEvent,
  type CapabilitySelection,
} from '../../shared/custom-capability/capability-bridge'
import { CAPABILITY_LIMITS } from '../../shared/custom-capability/capability-schema'

export interface BridgeTarget {
  sender: WebContents
  current: () => boolean
  invoke: (request: BridgeRequest) => Promise<unknown>
}

function failure(code: BridgeCode): BridgeResponse {
  return { ok: false, code, message: errorMessages[code] }
}

function quota(count: number, period: number) {
  const times: number[] = []
  return () => {
    const now = Date.now()
    while (times.length && times[0] <= now - period) times.shift()
    if (times.length >= count) return false
    times.push(now)
    return true
  }
}

export class CapabilityBridgeIpc {
  private targets = new Map<
    number,
    { target: BridgeTarget; all: () => boolean; write: () => boolean; error: () => boolean }
  >()
  constructor(private ipc: IpcMain) {
    ipc.handle(capabilityInvoke, this.handle)
  }
  register(target: BridgeTarget) {
    const id = target.sender.id
    this.targets.set(id, {
      target,
      all: quota(60, 1000),
      write: quota(5, 1000),
      error: quota(5, 10000),
    })
    return () => {
      if (this.targets.get(id)?.target === target) this.targets.delete(id)
    }
  }
  private handle = async (event: IpcMainInvokeEvent, payload: unknown): Promise<BridgeResponse> => {
    const { sender } = event
    if (sender.isDestroyed() || !event.senderFrame || sender.mainFrame !== event.senderFrame)
      return failure('denied')
    const id = sender.id
    const entry = this.targets.get(id)
    if (!entry || entry.target.sender !== sender) return failure('denied')
    const valid = () =>
      this.targets.get(id) === entry && !sender.isDestroyed() && entry.target.current()
    try {
      if (!valid()) return failure('stale')
      if (!entry.all()) return failure('rate-limited')
      const parsed = bridgeRequest.safeParse(payload)
      if (!parsed.success) return failure('invalid')
      const req = parsed.data
      if (
        (req.type === 'writeFile' && !entry.write()) ||
        (req.type === 'reportError' && !entry.error())
      )
        return failure('rate-limited')
      if (
        req.type === 'reportError' &&
        (Buffer.byteLength(req.message) > 2048 || Buffer.byteLength(req.stack ?? '') > 8192)
      )
        return failure('too-large')
      const value = await entry.target.invoke(req)
      return valid() ? { ok: true, value } : failure('stale')
    } catch (error) {
      if (!valid()) return failure('stale')
      return failure(error instanceof CapabilityError ? error.code : 'unavailable')
    }
  }
  dispose() {
    this.ipc.removeHandler(capabilityInvoke)
    this.targets.clear()
  }
}

const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
function checkJson(value: unknown, depth = 1, seen = new Set<object>()) {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    Number.isFinite(value)
  )
    return
  if (
    typeof value !== 'object' ||
    depth > 10 ||
    seen.has(value) ||
    (!Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  )
    throw new CapabilityError('invalid')
  seen.add(value)
  for (const [key, child] of Object.entries(value)) {
    if (forbidden.has(key)) throw new CapabilityError('invalid')
    checkJson(child, depth + 1, seen)
  }
}
function checkState(state: CapabilityState) {
  checkJson(state)
  if (Buffer.byteLength(JSON.stringify(state)) > CAPABILITY_LIMITS.stateBytes)
    throw new CapabilityError('too-large')
}

export class CapabilityStateBus {
  private state: CapabilityState = {}
  private revision = 0
  constructor(
    private allows: (path: string) => boolean,
    private emit: (event: BridgeEvent) => void,
    private persist: (selection?: CapabilitySelection) => Promise<unknown>,
    selection?: CapabilitySelection,
  ) {
    if (selection && (!selection.path || allows(selection.path)))
      this.state.selection = { ...selection }
  }
  get() {
    return { revision: this.revision, state: this.state }
  }
  async set(patch: CapabilityState, source: Slot | 'host') {
    checkState(patch)
    const next = { ...this.state }
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key]
      else next[key] = value
    }
    checkState(next)
    const changed = Object.hasOwn(patch, 'selection')
    const parsed = selectionSchema.optional().safeParse(next.selection)
    if (!parsed.success) throw new CapabilityError('invalid')
    if (parsed.data?.path && !this.allows(parsed.data.path)) throw new CapabilityError('denied')
    this.state = next
    this.revision++
    const snapshot = this.get()
    this.emit({ type: 'state-changed', payload: { ...snapshot, source } })
    if (changed) await this.persist(parsed.data)
    return snapshot
  }
}
