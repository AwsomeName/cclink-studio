import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow, IpcMain, Rectangle } from 'electron'
import {
  capabilityViewIpcEvents,
  CapabilityError,
  type BridgeEvent,
  type BridgeRequest,
  type CapabilityState,
  type Slot,
  type StudioCapability,
} from '../../shared/custom-capability/capability-bridge'
import { capabilityMime } from '../../shared/custom-capability/capability-schema'
import {
  disableGuestAPIs,
  IsolatedViewHost,
  IsolatedViewSession,
} from '../isolated-view/isolated-view-host'
import { CapabilityBridgeIpc, CapabilityStateBus } from './capability-bridge-ipc'
import { definitionPath } from './capability-definition'
import { projectKey } from './capability-local-store'
import type { CustomCapabilityService, TrustedDefinition } from './custom-capability-service'

const csp =
  "default-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; webrtc 'block'"
export function serveCapability(files: TrustedDefinition['files'], req: Request) {
  const path = decodeURIComponent(new URL(req.url).pathname.slice(1))
  const bytes = files.get(path)
  const mime = capabilityMime(path)
  if (req.method !== 'GET' || !bytes || !mime) return new Response(null, { status: 404 })
  const body =
    mime === 'text/html'
      ? '<!doctype html><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><script>' +
        disableGuestAPIs +
        '</script>' +
        bytes.toString('utf8')
      : new Uint8Array(bytes)
  return new Response(body, {
    headers: {
      'Content-Type': mime + (mime.startsWith('text/') ? '; charset=utf-8' : ''),
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

class CapabilityView extends IsolatedViewHost {
  lastInput = 0
  private unregisterBridge?: () => void
  constructor(
    win: BrowserWindow,
    session: IsolatedViewSession,
    readonly slot: Slot,
    private definition: TrustedDefinition,
    private live: () => boolean,
    fail: () => void,
  ) {
    super(win, session, live, join(__dirname, '../preload/capabilityView.js'), fail)
    this.view.webContents.on('input-event', (_event, input) => {
      if (['mouseDown', 'keyDown', 'rawKeyDown'].includes(input.type)) this.lastInput = Date.now()
    })
  }
  connect(bridge: CapabilityBridgeIpc, invoke: (req: BridgeRequest) => Promise<unknown>) {
    this.unregisterBridge = bridge.register({
      sender: this.view.webContents,
      current: this.live,
      invoke,
    })
    return this.start(this.slot + '.html', new Error('能力页面加载失败'))
  }
  handshake() {
    this.ready?.(true)
  }
  async serve(req: Request) {
    if (this.closed || !this.live()) return new Response(null, { status: 403 })
    return serveCapability(this.definition.files, req)
  }
  override close() {
    this.unregisterBridge?.()
    super.close()
  }
}

type Status = 'default' | 'loading' | 'ready' | 'error' | 'blocked'
type ViewError = { slot: Slot; message: string; stack?: string }
type AgentRequest = Extract<BridgeRequest, { type: 'sendToWorkAgent' }>
export interface ViewHooks {
  changed?: (instance: string) => void
  files?: (instance: string) => void
  agent?: (
    instance: string,
    request: AgentRequest,
  ) => ReturnType<StudioCapability['sendToWorkAgent']>
}
type Watcher = { refresh: () => Promise<void>; stop: () => void }
interface Instance {
  root: string
  id: string
  key: string
  generation: number
  loading?: Promise<void>
  slots: Map<Slot, CapabilityView>
  status: Record<Slot, Status>
  rects: Map<Slot, Rectangle | null>
  boundsSequence: Record<Slot, number>
  session: IsolatedViewSession
  error?: ViewError
  bus?: CapabilityStateBus
  dataWatch?: Watcher
  sourceWatch?: FSWatcher
  healthTimer?: NodeJS.Timeout
  reloadTimer?: NodeJS.Timeout
  hash?: string
  previous?: Map<Slot, CapabilityView>
}

export class CapabilityViewManager {
  private bridge: CapabilityBridgeIpc
  private instances = new Map<string, Instance>()
  private counter = 0
  private closed = false
  private offChange: () => void
  constructor(
    private win: BrowserWindow,
    private readonly capabilityService: CustomCapabilityService,
    ipc: IpcMain,
    private active: () => string | null,
    private hooks: ViewHooks = {},
  ) {
    this.bridge = new CapabilityBridgeIpc(ipc)
    win.webContents.on('did-start-loading', this.reset)
    win.on('closed', this.reset)
    win.on('focus', this.refresh)
    this.offChange = capabilityService.onChange((root, id) => {
      for (const [instance, item] of this.instances)
        if (root === item.root && id === item.id) {
          void item.dataWatch?.refresh()
          this.schedule(instance, item, 0)
        }
    })
  }
  private current(instance: string, item: Instance, generation: number) {
    if (
      this.closed ||
      this.instances.get(instance) !== item ||
      generation !== item.generation ||
      this.win.isDestroyed()
    )
      return false
    const root = this.active()
    try {
      return !!root && projectKey(root) === item.key && projectKey(item.root) === item.key
    } catch {
      return false
    }
  }
  async mount(root: string, id: string, instance: string) {
    const active = this.active()
    const key = projectKey(root)
    if (this.closed || !active || projectKey(active) !== key || this.win.isDestroyed())
      throw new CapabilityError('denied')
    this.unmount(instance)
    const item: Instance = {
      root,
      id,
      key,
      generation: ++this.counter,
      slots: new Map(),
      rects: new Map(),
      boundsSequence: { main: 0, sidebar: 0 },
      status: { main: 'loading', sidebar: 'default' },
      session: new IsolatedViewSession('studio-capability', 'capability-' + randomUUID()),
    }
    this.instances.set(instance, item)
    try {
      await this.load(instance, item)
      if (!this.current(instance, item, item.generation)) throw new CapabilityError('stale')
      return this.inspect(instance)
    } catch (error) {
      if (this.instances.get(instance) === item) this.unmount(instance)
      throw error
    }
  }
  private schedule(instance: string, item: Instance, delay = 500) {
    clearTimeout(item.reloadTimer)
    item.reloadTimer = setTimeout(() => {
      if (this.instances.get(instance) !== item) return
      void this.load(instance, item).catch(() => {
        if (this.instances.get(instance) === item) {
          this.unmount(instance)
          this.hooks.changed?.(instance)
        }
      })
    }, delay)
  }
  private load(instance: string, item: Instance) {
    // Focus, file changes and Studio commands can all arrive during the same handshake.
    const next = (item.loading ?? Promise.resolve()).then(() => this.loadGeneration(instance, item))
    item.loading = next.catch(() => {})
    return next
  }
  private async loadGeneration(instance: string, item: Instance) {
    const initial = item.generation
    if (!this.current(instance, item, initial)) throw new CapabilityError('stale')
    const def = await this.capabilityService.loadView(item.root, item.id)
    if (!this.current(instance, item, initial) || item.key !== def.project.key)
      throw new CapabilityError('stale')
    item.root = def.project.root
    if (item.hash === def.hash && item.sourceWatch) return
    item.hash = def.hash
    const generation = (item.generation = ++this.counter)
    const live = () => this.current(instance, item, generation)
    const assertCurrent = () => {
      if (!live()) throw new CapabilityError('stale')
    }
    clearTimeout(item.healthTimer)
    item.sourceWatch?.close()
    item.sourceWatch = undefined
    item.dataWatch?.stop()
    for (const view of item.previous?.values() ?? []) view.close()
    item.previous = item.slots
    item.slots = new Map()
    item.error = undefined
    item.status = { main: 'loading', sidebar: def.hasSidebar ? 'loading' : 'default' }
    const emit = (event: BridgeEvent) => {
      if (!live()) return
      for (const view of item.slots.values()) {
        const sender = view.view.webContents
        if (!sender.isDestroyed()) sender.send(capabilityViewIpcEvents.event, event)
      }
      if (event.type === 'files-changed') this.hooks.files?.(instance)
      else this.hooks.changed?.(instance)
    }
    const data = this.capabilityService.data(def, assertCurrent)
    const bus = (item.bus = new CapabilityStateBus(
      (path) => data.allows(path),
      emit,
      (selection) => this.capabilityService.select(def, selection),
      def.selection,
    ))
    item.dataWatch = data.watch((paths) => emit({ type: 'files-changed', payload: { paths } }))
    const reload = () => {
      if (live()) this.schedule(instance, item)
    }
    try {
      item.sourceWatch = watch(
        definitionPath(item.root, item.id),
        { recursive: true, persistent: false },
        reload,
      )
      item.sourceWatch.on('error', () => {
        if (!live()) return
        item.sourceWatch?.close()
        item.sourceWatch = undefined
        reload()
      })
    } catch {
      /* Window focus also rechecks the definition. */
    }
    const report = (error: ViewError) => {
      if (!live()) return
      item.error = error
      clearTimeout(item.healthTimer)
      void this.capabilityService.health(def, 'error').catch(() => {})
      this.hooks.changed?.(instance)
    }
    const start = async (slot: Slot) => {
      const failed = () => {
        if (!live()) return
        item.status[slot] = 'error'
        item.slots.delete(slot)
        report({ slot, message: '能力页面加载失败或失去响应' })
      }
      const view = new CapabilityView(this.win, item.session, slot, def, live, failed)
      item.slots.set(slot, view)
      try {
        await view.connect(this.bridge, async (req) => {
          assertCurrent()
          switch (req.type) {
            case 'ready':
              return view.handshake()
            case 'getState':
              return bus.get()
            case 'setState':
              return bus.set(req.patch, slot)
            case 'readFile':
              return data.read(req.path)
            case 'writeFile':
              return data.write(req.path, req.content, req.expectedHash)
            case 'listFiles':
              return data.list(req.pattern)
            case 'reportError':
              return report({ slot, message: req.message, stack: req.stack })
            case 'sendToWorkAgent': {
              if (req.selection?.path && !data.allows(req.selection.path))
                throw new CapabilityError('denied')
              if (!this.hooks.agent) throw new CapabilityError('unavailable')
              const submit = req.submit && view.visible && Date.now() - view.lastInput <= 1000
              if (submit) view.lastInput = 0
              return this.hooks.agent(instance, { ...req, submit })
            }
          }
        })
        if (!live()) return
        item.status[slot] = 'ready'
        view.show(item.rects.get(slot) ?? null)
      } catch {
        view.close()
        if (!view.failed) failed()
      }
    }
    await Promise.all([start('main'), def.hasSidebar ? start('sidebar') : undefined])
    if (!live()) return
    for (const view of item.previous.values()) view.close()
    item.previous = undefined
    if (!item.error)
      item.healthTimer = setTimeout(() => {
        if (live() && !item.error) void this.capabilityService.health(def, 'ready').catch(() => {})
      }, 5000)
    this.hooks.changed?.(instance)
  }
  owns(instance: string, root: string, id: string) {
    const item = this.instances.get(instance)
    return (
      !!item &&
      item.id === id &&
      item.key === projectKey(root) &&
      this.current(instance, item, item.generation)
    )
  }
  recentError(root: string, id: string) {
    for (const item of this.instances.values())
      if (item.key === projectKey(root) && item.id === id) return item.error
  }
  inspect(instance: string) {
    const item = this.instances.get(instance)
    if (!item) return
    return {
      instance,
      generation: item.generation,
      ...item.status,
      error: item.error,
      ...item.bus?.get(),
    }
  }
  async setState(instance: string, patch: CapabilityState) {
    const item = this.instances.get(instance)
    if (!item?.bus || !this.current(instance, item, item.generation))
      throw new CapabilityError('stale')
    return item.bus.set(patch, 'host')
  }
  bounds(instance: string, slot: Slot, rect: Rectangle | null, sequence: number) {
    const item = this.instances.get(instance)
    // The foreground origin guard is async. An older hide or show may finish last.
    if (!item || sequence <= item.boundsSequence[slot]) return
    item.boundsSequence[slot] = sequence
    item.rects.set(slot, rect)
    if (!rect) item.previous?.get(slot)?.show(null)
    if (item.status[slot] === 'ready') item.slots.get(slot)?.show(rect)
  }
  refresh = () => {
    for (const [instance, item] of this.instances) {
      void item.dataWatch?.refresh()
      this.schedule(instance, item, 0)
    }
  }
  unmount(instance: string) {
    const item = this.instances.get(instance)
    if (!item) return
    this.instances.delete(instance)
    clearTimeout(item.healthTimer)
    clearTimeout(item.reloadTimer)
    item.session.dispose()
    item.sourceWatch?.close()
    item.dataWatch?.stop()
  }
  reset = () => {
    for (const key of this.instances.keys()) this.unmount(key)
  }
  async dispose() {
    this.closed = true
    this.bridge.dispose()
    this.offChange()
    this.win.off('closed', this.reset)
    this.win.off('focus', this.refresh)
    if (!this.win.webContents.isDestroyed())
      this.win.webContents.off('did-start-loading', this.reset)
    const items = [...this.instances.values()]
    this.instances.clear()
    for (const item of items) item.session.dispose()
    await this.capabilityService.dispose()
    for (const item of items) {
      clearTimeout(item.healthTimer)
      clearTimeout(item.reloadTimer)
      item.sourceWatch?.close()
      item.dataWatch?.stop()
    }
  }
}
