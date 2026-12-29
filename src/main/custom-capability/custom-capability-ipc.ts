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

type Scope = { workspacePath: string; id: string; instance: string }
export function registerCustomCapabilityIpc(
  win: BrowserWindow,
  guard: TrustedRendererGuard,
  service: CustomCapabilityService,
  views: CapabilityViewManager,
  hooks: ViewHooks,
  eligible: (id: string, root: string) => Promise<boolean>,
) {
  const scopes = new Map<string, Scope>()
  const pending = new Map<
    string,
    { scope: Scope; generation: number; finish: (status: AgentRequestStatus) => void }
  >()
  const active = (root: string) =>
    !win.isDestroyed() &&
    !win.webContents.isDestroyed() &&
    guard.workspaceActivation?.().workspacePath === root
  function current(scope: Scope) {
    if (!views.owns(scope.instance, scope.workspacePath, scope.id)) throw Error('能力视图已关闭')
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
  function change(workspacePath: string, id: string, reason: string) {
    if (active(workspacePath))
      win.webContents.send(customCapabilityIpcEvents.changed, { workspacePath, id, reason })
  }
  hooks.changed = (instance) => {
    const scope = scopes.get(instance)
    if (!scope || !active(scope.workspacePath)) return
    const { workspacePath, id } = scope
    if (!views.inspect(instance)) {
      scopes.delete(instance)
      return change(workspacePath, id, 'unmounted')
    }
    win.webContents.send(customCapabilityIpcEvents.viewChanged, {
      workspacePath,
      id,
      view: project(instance),
    })
  }
  hooks.files = (instance) => {
    const scope = scopes.get(instance)
    if (scope) change(scope.workspacePath, scope.id, 'files')
  }
  hooks.agent = async (instance, request) => {
    const scope = scopes.get(instance)
    if (!scope || !active(scope.workspacePath) || pending.size >= 16) return { status: 'busy' }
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
      if (active(event.workspacePath))
        win.webContents.send(customCapabilityIpcEvents.designFinished, event)
    },
    refresh: (root, id) => {
      if (active(root)) {
        views.refresh()
        change(root, id, 'files')
      }
    },
  })
  const unsubscribe = service.onChange((root, id) => change(root, id, 'definition'))
  function reset() {
    scopes.clear()
    for (const request of pending.values()) request.finish('busy')
  }
  win.webContents.on('did-start-loading', reset)
  registerTrustedIpcContract(customCapabilityIpcContracts.list, guard, async (_event, i) =>
    service.list(i.workspacePath),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.open, guard, async (_event, i) =>
    service.open(i.workspacePath, i.id),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.create, guard, async (_event, i) =>
    service.create(i.workspacePath, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.snapshots, guard, async (_event, i) =>
    service.snapshots(i.workspacePath, i.id),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.mount, guard, async (_event, i) => {
    if (scopes.has(i.instance)) throw Error('视图已挂载')
    scopes.set(i.instance, i)
    try {
      await views.mount(i.workspacePath, i.id, i.instance)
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
    if (!scopes.has(i.instance)) return
    current(i)
    views.unmount(i.instance)
    scopes.delete(i.instance)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.setState, guard, async (_event, i) => {
    current(i)
    return views.setState(i.instance, i.patch)
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.dataFiles, guard, async (_event, i) => {
    const def = await service.loadTrusted(i.workspacePath, i.id)
    return (await service.data(def, def.project.assertCurrent).list()).files
  })
  registerTrustedIpcContract(customCapabilityIpcContracts.session, guard, async (_event, i) =>
    binding.session(i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.bindSession, guard, async (_event, i) =>
    binding.bindSession(i),
  )
  registerTrustedIpcContract(
    customCapabilityIpcContracts.ackAgentRequest,
    guard,
    async (_event, i) => {
      const request = pending.get(i.requestId)
      if (!request || request.scope.workspacePath !== i.workspacePath || request.scope.id !== i.id)
        throw Error('请求已过期')
      current(request.scope)
      if (request.generation !== project(request.scope.instance).generation)
        throw Error('能力版本已变化')
      request.finish(i.status)
    },
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.rename, guard, async (_event, i) =>
    service.rename(i.workspacePath, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.remove, guard, async (_event, i) =>
    service.remove(i.workspacePath, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.trust, guard, async (_event, i) =>
    service.trust(i.workspacePath, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.restore, guard, async (_event, i) =>
    service.restore(i.workspacePath, i.id, i),
  )
  registerTrustedIpcContract(customCapabilityIpcContracts.setSidebar, guard, async (_event, i) =>
    service.setSidebar(i.workspacePath, i.id, i),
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
