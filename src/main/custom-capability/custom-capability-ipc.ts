import {
  localWorkspaceRef,
  sameWorkspaceIdentity,
  type ProjectRef,
} from '../../shared/workspace-ref'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import type { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  capabilityViewSchema,
  customCapabilityIpcEvents,
  type AgentRequestStatus,
} from '../../shared/ipc/custom-capability'
import { customCapabilityIpcContracts } from '../../shared/ipc/custom-capability-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { CapabilityAgentBinding } from './capability-agent-binding'
import type { CustomCapabilityService } from './custom-capability-service'
import type { CapabilityViewManager, ViewHooks } from './capability-view-manager'

function local(ref: ProjectRef) {
  if (ref.kind !== 'local') throw new CapabilityError('read-only')
  return ref.path
}
type Scope = { workspaceRef: ProjectRef; id: string; instance: string }
export function registerCustomCapabilityIpc(
  win: BrowserWindow,
  guard: TrustedRendererGuard,
  service: CustomCapabilityService,
  views: CapabilityViewManager,
  hooks: ViewHooks,
  eligible: (id: string, root: string) => Promise<boolean>,
  isFixed: (path: string) => boolean,
) {
  const scopes = new Map<string, Scope>()
  const pending = new Map<
    string,
    { scope: Scope; generation: number; finish: (status: AgentRequestStatus) => void }
  >()
  const active = (root: ProjectRef) =>
    !win.isDestroyed() &&
    !win.webContents.isDestroyed() &&
    sameWorkspaceIdentity(guard.workspaceActivation?.().ref ?? { kind: 'global' }, root)
  function current(scope: Scope) {
    if (!views.owns(scope.instance, scope.workspaceRef, scope.id)) throw Error('能力视图已关闭')
  }
  function project(instance: string) {
    const view = views.inspect(instance)
    if (!view) throw Error('能力视图已关闭')
    const { state, ...rest } = view
    return capabilityViewSchema.parse({
      ...rest,
      revision: view.revision ?? 0,
      selection: state?.selection,
    })
  }
  function change(workspaceRef: ProjectRef, id: string | null, reason: string) {
    if (active(workspaceRef))
      win.webContents.send(customCapabilityIpcEvents.changed, { workspaceRef, id, reason })
  }
  hooks.changed = (instance) => {
    const scope = scopes.get(instance)
    if (!scope || !active(scope.workspaceRef)) return
    const { workspaceRef, id } = scope
    if (!views.inspect(instance)) {
      scopes.delete(instance)
      return change(workspaceRef, id, 'unmounted')
    }
    win.webContents.send(customCapabilityIpcEvents.viewChanged, {
      workspaceRef,
      id,
      view: project(instance),
    })
  }
  hooks.files = (instance) => {
    const scope = scopes.get(instance)
    if (scope) change(scope.workspaceRef, scope.id, 'files')
  }
  hooks.openFile = (instance, path) => {
    const scope = scopes.get(instance)
    if (!scope || !active(scope.workspaceRef)) throw new CapabilityError('stale')
    current(scope)
    const { workspaceRef, id } = scope
    win.webContents.send(customCapabilityIpcEvents.openFile, {
      workspaceRef,
      id,
      instance,
      path,
      generation: project(instance).generation,
    })
  }
  hooks.agent = async (instance, request) => {
    const scope = scopes.get(instance)
    if (!scope || !active(scope.workspaceRef) || pending.size >= 16) return { status: 'busy' }
    current(scope)
    const generation = project(instance).generation
    const requestId = randomUUID()
    return new Promise((resolve) => {
      const finish = (status: AgentRequestStatus) => {
        clearTimeout(timer)
        pending.delete(requestId)
        resolve({ status })
      }
      // The existing Agent controller may wait for the submitted turn to settle.
      const timer = setTimeout(() => finish('busy'), request.submit ? 600_000 : 15_000)
      pending.set(requestId, { scope, generation, finish })
      const { message, selection, submit } = request
      win.webContents.send(customCapabilityIpcEvents.agentRequest, {
        ...scope,
        requestId,
        message,
        selection,
        submit: !!submit,
      })
    })
  }
  const binding = new CapabilityAgentBinding(service, {
    eligible,
    error: (root, id) => views.recentError(root, id),
    finished: (event) => {
      const { workspacePath, ...rest } = event
      const workspaceRef = localWorkspaceRef(workspacePath)
      if (active(workspaceRef))
        win.webContents.send(customCapabilityIpcEvents.designFinished, { ...rest, workspaceRef })
    },
    refresh: (root, id) => {
      if (active(localWorkspaceRef(root))) {
        views.refresh()
        change(localWorkspaceRef(root), id, 'files')
      }
    },
  })
  const unsubscribe = service.onChange(change)
  function reset() {
    scopes.clear()
    for (const request of pending.values()) request.finish('busy')
  }
  win.webContents.on('did-start-loading', reset)
  registerTrustedIpcContract(customCapabilityIpcContracts.preview, guard, async (_, i) => {
    current(i)
    await views.preview(i.instance, i.snapshotId)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.home, guard, async (_, i) => {
    if (i.workspaceRef.kind === 'local' && isFixed(i.workspaceRef.path))
      throw new CapabilityError('denied')
    return service.home(i.workspaceRef, i.selection)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.list, guard, async (_event, i) =>
    service.list(i.workspaceRef),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.open, guard, async (_event, i) =>
    service.open(i.workspaceRef, i.id),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.create, guard, async (_event, i) =>
    service.create(i.workspaceRef, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.snapshots, guard, async (_event, i) =>
    service.snapshots(i.workspaceRef, i.id),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.mount, guard, async (_event, i) => {
    if (scopes.has(i.instance)) throw Error('视图已挂载')
    scopes.set(i.instance, i)
    try {
      await views.mount(i.workspaceRef, i.id, i.instance, i.preview)
      current(i)
      return project(i.instance)
    } catch (error) {
      if (scopes.get(i.instance) === i) scopes.delete(i.instance)
      throw error
    }
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.bounds, guard, async (_event, i) => {
    current(i)
    views.bounds(i.instance, i.slot, i.rect, i.sequence)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.unmount, guard, async (_event, i) => {
    if (!scopes.has(i.instance)) {
      if (![...scopes.values()].some((s) => s.id === i.id)) service.cancel(i.id)
      return
    }
    current(i)
    views.unmount(i.instance)
    scopes.delete(i.instance)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.setState, guard, async (_event, i) => {
    current(i)
    return views.setState(i.instance, i.patch)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.dataFiles, guard, async (_event, i) => {
    const mounted = i.workspaceRef.kind === 'remote' && views.mountedData(i.workspaceRef, i.id)
    if (mounted) return (await mounted.list()).files
    const def = await service.loadTrusted(i.workspaceRef, i.id)
    return (await service.data(def, def.project.assertCurrent).list()).files
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.session, guard, async (_event, i) =>
    i.workspaceRef.kind === 'remote'
      ? { conversationId: (await service.remoteSession(i.workspaceRef, i.id, i.mode)) ?? null }
      : binding.session({ ...i, workspacePath: local(i.workspaceRef) }),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.bindSession, guard, async (_event, i) =>
    binding.bindSession({ ...i, workspacePath: local(i.workspaceRef) }),
  )
  registerTrustedIpcContract(
    customCapabilityIpcContracts.ackAgentRequest,
    guard,
    async (_event, i) => {
      const request = pending.get(i.requestId)
      if (
        !request ||
        !sameWorkspaceIdentity(request.scope.workspaceRef, i.workspaceRef) ||
        request.scope.id !== i.id
      )
        throw Error('请求已过期')
      current(request.scope)
      if (request.generation !== project(request.scope.instance).generation)
        throw Error('能力版本已变化')
      request.finish(i.status)
    },
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.rename, guard, async (_event, i) =>
    service.rename(i.workspaceRef, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.remove, guard, async (_event, i) =>
    service.remove(i.workspaceRef, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.trust, guard, async (_event, i) =>
    service.trust(i.workspaceRef, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.restore, guard, async (_event, i) =>
    service.restore(i.workspaceRef, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.setSidebar, guard, async (_event, i) =>
    service.setSidebar(i.workspaceRef, i.id, i),
  )
  return {
    binding,
    reset,
    off: () => {
      reset()
      unsubscribe()
      if (!win.webContents.isDestroyed()) win.webContents.off('did-start-loading', reset)
    },
  }
}
