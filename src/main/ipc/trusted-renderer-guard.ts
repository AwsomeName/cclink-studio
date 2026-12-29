import {
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { sameWorkspaceIdentity, type WorkspaceRef } from '../../shared/workspace-ref'
import { fileURLToPath } from 'node:url'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import { getRuntimeLagSampler } from '../diagnostics/runtime-lag-sampler'
import type { WorkbenchWindowRole } from '../../shared/ipc/workbench-window'

type TrustedRendererEvent = IpcMainInvokeEvent | IpcMainEvent

export class UntrustedIpcSenderError extends Error {
  readonly code = 'UNTRUSTED_IPC_SENDER'

  constructor() {
    super('IPC 调用方不是受信任的工作台主页面')
    this.name = 'UntrustedIpcSenderError'
  }
}

export interface TrustedRendererGuard {
  assertWorkspaceOrigin?: (root: string) => Promise<void>
  onWorkspaceChanged?: (listener: () => void) => () => void
  workspaceActivation?: () => import('../../shared/ipc/workspace-state').ActiveLocalWorkspaceSnapshot & {
    ref?: WorkspaceRef
  }
  assert(event: TrustedRendererEvent): void
  isTrusted(event: TrustedRendererEvent): boolean
  readonly ipcRegistrations?: TrustedIpcRegistrationScope
}

export interface TrustedRendererIdentity {
  windowId: string
  role: WorkbenchWindowRole
  webContents: WebContents
}

export interface TrustedRendererRegistry extends TrustedRendererGuard {
  register(input: {
    windowId: string
    role: WorkbenchWindowRole
    webContents: WebContents
    rendererEntryUrl: string
    isHostDestroyed?: () => boolean
  }): () => void
  resolve(event: TrustedRendererEvent): TrustedRendererIdentity | null
  assertRole(
    event: TrustedRendererEvent,
    allowedRoles: readonly WorkbenchWindowRole[],
  ): TrustedRendererIdentity
}

export interface TrustedIpcRegistrar {
  handle<Args extends unknown[], Result>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: Args) => Result,
  ): void
}

export class TrustedIpcRegistrationScope {
  private readonly handlerChannels = new Set<string>()
  private readonly disposers: Array<() => void> = []
  private disposed = false

  handle<Args extends unknown[], Result>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: Args) => Result,
  ): void {
    this.assertActive()
    if (this.handlerChannels.has(channel)) {
      throw new Error(`IPC handler 重复注册: ${channel}`)
    }
    ipcMain.handle(channel, handler)
    this.handlerChannels.add(channel)
    this.disposers.push(() => {
      ipcMain.removeHandler(channel)
      this.handlerChannels.delete(channel)
    })
  }

  on<Args extends unknown[]>(
    channel: string,
    listener: (event: IpcMainEvent, ...args: Args) => void,
  ): void {
    this.assertActive()
    ipcMain.on(channel, listener)
    this.disposers.push(() => ipcMain.removeListener(channel, listener))
  }

  onDispose(cleanup: () => void): void {
    this.assertActive()
    this.disposers.push(cleanup)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const dispose of [...this.disposers].reverse()) {
      try {
        dispose()
      } catch (error) {
        console.warn('[CCLink Studio] IPC registration 清理出错:', error)
      }
    }
    this.disposers.length = 0
    this.handlerChannels.clear()
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('IPC registration scope 已释放')
  }
}

export function createTrustedRendererRegistry(): TrustedRendererRegistry {
  const ipcRegistrations = new TrustedIpcRegistrationScope()
  const entriesByWebContents = new Map<
    WebContents,
    TrustedRendererIdentity & {
      rendererEntryUrl: string
      isHostDestroyed?: () => boolean
    }
  >()
  const entriesByWindowId = new Map<string, WebContents>()
  const resolve = (event: TrustedRendererEvent): TrustedRendererIdentity | null => {
    const entry = entriesByWebContents.get(event.sender)
    if (!entry || entry.isHostDestroyed?.()) return null
    if (entry.webContents.isDestroyed()) return null
    if (!event.senderFrame || event.senderFrame !== entry.webContents.mainFrame) return null
    if (!isAllowedMainRendererUrl(event.senderFrame.url, entry.rendererEntryUrl)) return null
    return {
      windowId: entry.windowId,
      role: entry.role,
      webContents: entry.webContents,
    }
  }
  const isTrusted = (event: TrustedRendererEvent): boolean => {
    return resolve(event)?.role === 'main'
  }
  return {
    ipcRegistrations,
    register(input): () => void {
      if (entriesByWindowId.has(input.windowId)) {
        throw new Error(`可信窗口 ID 重复注册: ${input.windowId}`)
      }
      if (entriesByWebContents.has(input.webContents)) {
        throw new Error(`可信 WebContents 重复注册: ${input.windowId}`)
      }
      const entry = { ...input }
      entriesByWebContents.set(input.webContents, entry)
      entriesByWindowId.set(input.windowId, input.webContents)
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        if (entriesByWebContents.get(input.webContents) === entry) {
          entriesByWebContents.delete(input.webContents)
        }
        if (entriesByWindowId.get(input.windowId) === input.webContents) {
          entriesByWindowId.delete(input.windowId)
        }
      }
    },
    resolve,
    assertRole(event, allowedRoles): TrustedRendererIdentity {
      const identity = resolve(event)
      if (!identity || !allowedRoles.includes(identity.role)) throw new UntrustedIpcSenderError()
      return identity
    },
    isTrusted,
    assert(event): void {
      if (!isTrusted(event)) throw new UntrustedIpcSenderError()
    },
  }
}

export function createTrustedRendererGuard(
  mainWindow: BrowserWindow,
  rendererEntryUrl: string,
): TrustedRendererRegistry {
  const registry = createTrustedRendererRegistry()
  registry.register({
    windowId: 'main',
    role: 'main',
    webContents: mainWindow.webContents,
    rendererEntryUrl,
    isHostDestroyed: () => mainWindow.isDestroyed(),
  })
  return registry
}

/**
 * 记录 handler 的同步执行时间（主进程被它独占的时间）和含异步等待的总耗时，供运行期卡顿采样
 * 定位是哪个通道在拖慢主进程。不改变 handler 的返回值或异常。
 */
function timeIpcHandler<Result>(
  kind: 'invoke' | 'listener',
  channel: string,
  run: () => Result,
): Result {
  const sampler = getRuntimeLagSampler()
  if (!sampler) return run()
  const started = performance.now()
  let syncMs = 0
  let result: Result
  try {
    result = run()
  } catch (error) {
    syncMs = performance.now() - started
    sampler.recordCall(kind, channel, syncMs, syncMs)
    throw error
  }
  syncMs = performance.now() - started
  if (result && typeof (result as { then?: unknown }).then === 'function') {
    const settle = (): void =>
      sampler.recordCall(kind, channel, syncMs, performance.now() - started)
    ;(result as unknown as PromiseLike<unknown>).then(settle, settle)
  } else {
    sampler.recordCall(kind, channel, syncMs, syncMs)
  }
  return result
}

export function registerTrustedIpcHandler<Args extends unknown[], Result>(
  channel: string,
  guard: TrustedRendererGuard,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => Result,
): void {
  const guardedHandler = (event: IpcMainInvokeEvent, ...args: Args): Result => {
    guard.assert(event)
    return timeIpcHandler('invoke', channel, () => handler(event, ...args))
  }
  if (guard.ipcRegistrations) guard.ipcRegistrations.handle(channel, guardedHandler)
  else ipcMain.handle(channel, guardedHandler)
}

/**
 * Handlers of trusted contracts, callable from inside the main process. The Owner runtime uses
 * them to run the same Owner services the renderer reaches through preload (ADR 0039). Nothing
 * here is exposed to any renderer.
 */
const localHandlers = new Map<string, (...args: unknown[]) => unknown>()
const LOCAL_EVENT = Object.freeze({ sender: null }) as unknown as IpcMainInvokeEvent

/** Calls a registered trusted contract in process, with the same argument parsing. */
export async function invokeTrustedLocally<Args extends unknown[], Result>(
  contract: IpcInvokeContract<Args, Result>,
  ...args: Args
): Promise<Result> {
  const handler = localHandlers.get(contract.channel)
  if (!handler) throw new Error(`${contract.channel} 尚未登记`)
  return (await handler(...args)) as Result
}

// Capture once before a dialog, queue or service await. Resolve the resource
// from its authoritative owner, never from the workspace selected on return.
export function captureForegroundWorkspace(guard: TrustedRendererGuard, event: IpcMainInvokeEvent) {
  const initial = guard.workspaceActivation?.()
  return (resource?: WorkspaceRef) => {
    if (event === LOCAL_EVENT) return true
    guard.assert(event)
    const current = guard.workspaceActivation?.()
    return (
      !!initial &&
      !!current &&
      initial.generation === current.generation &&
      initial.workspacePath === current.workspacePath &&
      (!initial.ref || (!!current.ref && sameWorkspaceIdentity(initial.ref, current.ref))) &&
      (!resource || (!!current.ref && sameWorkspaceIdentity(current.ref, resource)))
    )
  }
}

export function registerTrustedIpcContract<Args extends unknown[], Result>(
  contract: IpcInvokeContract<Args, Result>,
  guard: TrustedRendererGuard,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
): void {
  registerTrustedIpcHandler<unknown[], Result | Promise<Result>>(
    contract.channel,
    guard,
    (event, ...args) => {
      const receipt = contract.foreground ? args.shift() : undefined
      let parsedArgs: Args
      try {
        parsedArgs = contract.parseArgs(args)
      } catch (error) {
        if (contract.mapParseError) return contract.mapParseError(error)
        throw error
      }
      if (contract.foreground) {
        const active = guard.workspaceActivation?.()
        if (!active || receipt !== active.generation) throw Error('工作空间已变化，请重新确认操作')
        if (contract.foreground === 'workspace-ref') {
          const target = parsedArgs[0] as { workspaceRef: WorkspaceRef }
          if (
            !active.ref ||
            active.ref.kind === 'global' ||
            !sameWorkspaceIdentity(active.ref, target.workspaceRef) ||
            (active.ref.kind === 'local' && active.workspacePath !== active.ref.path)
          )
            throw Error('操作目标与当前项目不一致')
        }
        if (contract.foreground === 'local-root') {
          const target = parsedArgs[0]
          const path =
            typeof target === 'string'
              ? target
              : target && typeof target === 'object' && 'workspacePath' in target
                ? target.workspacePath
                : null
          if (!active.workspacePath || active.workspacePath !== path)
            throw Error('操作目标与当前本地项目不一致')
        }
        if (
          contract.foreground !== 'session' &&
          active.workspacePath &&
          guard.assertWorkspaceOrigin
        ) {
          const current = captureForegroundWorkspace(guard, event)
          return guard.assertWorkspaceOrigin(active.workspacePath).then(() => {
            if (!current()) throw Error('工作空间已变化，请重新确认操作')
            return handler(event, ...parsedArgs)
          })
        }
      }
      return handler(event, ...parsedArgs)
    },
  )
  // Publish the in-process route only after registration succeeds. An old window must
  // neither retain its services nor unregister a replacement window's route.
  const local = (...args: unknown[]) => handler(LOCAL_EVENT, ...contract.parseArgs(args))
  localHandlers.set(contract.channel, local)
  guard.ipcRegistrations?.onDispose(() => {
    if (localHandlers.get(contract.channel) === local) localHandlers.delete(contract.channel)
  })
}

export function createTrustedIpcRegistrar(guard: TrustedRendererGuard): TrustedIpcRegistrar {
  return {
    handle: (channel, handler) => registerTrustedIpcHandler(channel, guard, handler),
  }
}

export function registerTrustedIpcListener<Args extends unknown[]>(
  channel: string,
  guard: TrustedRendererGuard,
  listener: (event: IpcMainEvent, ...args: Args) => void,
): void {
  const guardedListener = (event: IpcMainEvent, ...args: Args): void => {
    if (!guard.isTrusted(event)) {
      console.warn(`[IPC] 已拒绝非受信任 renderer 的单向事件: ${channel}`)
      return
    }
    timeIpcHandler('listener', channel, () => listener(event, ...args))
  }
  if (guard.ipcRegistrations) guard.ipcRegistrations.on(channel, guardedListener)
  else ipcMain.on(channel, guardedListener)
}

export function disposeTrustedIpcRegistrations(guard: TrustedRendererGuard | null): void {
  guard?.ipcRegistrations?.dispose()
}

export function isAllowedMainRendererUrl(candidateUrl: string, rendererEntryUrl: string): boolean {
  try {
    const candidate = new URL(candidateUrl)
    const entry = new URL(rendererEntryUrl)
    if (entry.protocol === 'http:' || entry.protocol === 'https:') {
      return candidate.origin === entry.origin
    }
    if (entry.protocol === 'file:') {
      if (candidate.protocol !== 'file:') return false
      candidate.hash = ''
      candidate.search = ''
      entry.hash = ''
      entry.search = ''
      // Node encodes '~' as %7E while Chromium leaves it literal (notably RUNNER~1
      // and Windows short paths). Compare the exact decoded file paths; encoded
      // separators remain invalid and the WebContents/main-frame checks still apply.
      return fileURLToPath(candidate) === fileURLToPath(entry)
    }
    return false
  } catch {
    return false
  }
}
