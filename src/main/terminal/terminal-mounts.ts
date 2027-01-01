import { randomUUID } from 'node:crypto'
import {
  workspaceRefKey,
  sameWorkspaceIdentity,
  type RemoteWorkspaceRef,
} from '../../shared/workspace-ref'
import type { TerminalSessionRegistry } from './terminal-session-registry'
import type { TerminalSessionRecord, TerminalSessionStore } from './terminal-session-store'
import { sameTerminalRuntime } from '../../shared/terminal'
import type { ToolModule, ToolExecutionContext } from '../agent-core/tools/types'
import { TerminalOutputReader, terminalOutputTool } from './terminal-output-reader'

interface View {
  tabId: string
  after?: string
  afterSeq: number
  epoch: number
}
interface Grant {
  label?: string
  view: View
  sessionId: string
  conversationId: string
}

function readMountedOutput(
  reader: TerminalOutputReader,
  args: Record<string, unknown>,
  record: TerminalSessionRecord,
  view: View,
) {
  const source = record.outputBuffer
  const index = view.after ? source.findIndex((l) => l.id === view.after) : -1
  const chunks = source
    .slice(index + 1)
    .filter((l) => l.kind === 'stdout' || l.kind === 'stderr' || l.kind === 'error')
  return reader.read(args, chunks, index === -1 && source.length >= 1200)
}

export class TerminalMounts {
  private views = new Map<string, View>()
  private grants = new Map<string, Grant>()
  remoteRevoke?: (key: string, conversationId: string) => Promise<void>
  remoteTarget?: (id: string) => { terminalId: string; seq: number } | undefined
  constructor(private registry: TerminalSessionRegistry) {}
  attach(id: string, tabId: string) {
    for (const [other, view] of this.views)
      if (other !== id && view.tabId === tabId) this.close(other)
    const prev = this.views.get(id)
    if (prev?.tabId === tabId) return
    this.close(id)
    this.views.set(id, { tabId, afterSeq: 0, epoch: 0 })
  }
  close(id: string) {
    this.views.delete(id)
    for (const [key, g] of this.grants) if (g.sessionId === id) this.grants.delete(key)
  }
  dispose() {
    this.views.clear()
    this.grants.clear()
  }
  clear(id: string, after?: string) {
    const view = this.views.get(id)
    if (!view) return
    view.epoch++
    view.after = after
    // Only CCLink reads on the peer. Studio-buffered PTYs use the local output boundary.
    if (this.registry.get(id)?.runtime.transport === 'cclink') {
      const seq = this.remoteTarget?.(id)?.seq
      if (seq === undefined) {
        this.close(id)
        return
      }
      view.afterSeq = seq
    }
  }
  mount(sessionId: string, tabId: string, conversationId: string, label?: string) {
    const view = this.views.get(sessionId)
    if (!view || view.tabId !== tabId || !this.registry.get(sessionId))
      throw Error('终端未就绪或已关闭，请重新挂载')
    if (this.grants.size >= 2048) throw Error('终端挂载数量已达上限')
    const key = randomUUID()
    this.grants.set(key, { view, sessionId, conversationId, label })
    return key
  }
  revoke(key: string) {
    const g = this.grants.get(key)
    this.grants.delete(key)
    if (g && this.registry.get(g.sessionId)?.runtime.transport === 'cclink')
      return this.remoteRevoke?.(key, g.conversationId)
    return
  }
  resolve(key: string, conversationId: string) {
    const g = this.grants.get(key)
    if (!g || g.conversationId !== conversationId || this.views.get(g.sessionId) !== g.view) return
    const session = this.registry.get(g.sessionId)
    if (session) return { ...g, session }
    return
  }
  private resolveRemote(
    key: string,
    conversationId: string,
    ref: RemoteWorkspaceRef,
    bindPending: boolean,
  ) {
    const pending = this.grants.get(key)
    if (bindPending && pending?.conversationId === 'pending-remote') {
      const session = this.registry.get(pending.sessionId)
      if (!session || !sameWorkspaceIdentity(session.runtime.workspaceRef, ref)) return
      pending.conversationId = conversationId
    }
    const g = this.resolve(key, conversationId)
    if (
      !g ||
      g.session.runtime.location !== 'remote' ||
      g.session.runtime.transport !== ref.transport ||
      !sameWorkspaceIdentity(g.session.runtime.workspaceRef, ref)
    )
      return
    return g
  }
  remote(key: string, conversationId: string, ref: RemoteWorkspaceRef) {
    if (ref.transport !== 'cclink') return
    const g = this.resolveRemote(key, conversationId, ref, true)
    if (!g) return
    const target = this.remoteTarget?.(g.sessionId)
    if (!target) return
    return {
      ...(g.label ? { label: g.label } : {}),
      terminal_id: target.terminalId,
      after_seq: g.view.afterSeq,
    }
  }

  bindPending(keys: string[], conversationId: string, ref: RemoteWorkspaceRef) {
    // Bind every surviving grant even when one of the selected tabs has closed.
    const bound = keys.map((key) => this.resolveRemote(key, conversationId, ref, true))
    if (bound.some((item) => !item)) throw Error('终端挂载已失效，请移除或重新挂载')
  }

  /** CodexHost provides PTY events, but no remote terminal_read_output tool. */
  snapshots(
    store: Pick<TerminalSessionStore, 'currentSession'>,
    keys: string[],
    conversationId: string,
    ref: RemoteWorkspaceRef,
  ) {
    if (ref.transport !== 'codexhost') throw Error('终端与远程项目不匹配')
    return keys.map((key, index) => {
      const g = this.resolveRemote(key, conversationId, ref, false)
      const record = g && store.currentSession(g.sessionId)
      if (!g || !record || !sameTerminalRuntime(record.runtime, g.session.runtime))
        throw Error('终端挂载已失效，请移除或重新挂载')
      const id = 't' + (index + 1)
      const page = readMountedOutput(new TerminalOutputReader(), { ref: id }, record, g.view)
      // Bound the aggregate prompt even when several busy terminals are attached.
      const tail = page.output.slice(-8192).replace(/^[\uDC00-\uDFFF]/u, '')
      return {
        ref: id,
        label: g.label,
        status: record.status,
        output: tail,
        truncated: page.truncated || tail.length < page.output.length,
        masked: page.masked,
      }
    })
  }
}

export function terminalReadModule(runtime: {
  terminalSessionRegistry: TerminalSessionRegistry | null
  terminalSessionStore: TerminalSessionStore | null
}): ToolModule {
  const readers = new WeakMap<AbortSignal, TerminalOutputReader>()
  function valid(c?: ToolExecutionContext) {
    return !!(
      c?.terminalMounts?.length &&
      c.conversationId &&
      c.agentRunId &&
      c.trustedWorkspace &&
      c.trustedWorkspace.kind !== 'remote' &&
      !c.ownerSession &&
      !c.ownerExecutionId &&
      !c.scheduledTaskPolicy &&
      !c.articlePublishingPolicy &&
      !c.affairDiscussion &&
      !c.imageResearchPolicy
    )
  }
  return {
    name: 'terminal',
    tools: [terminalOutputTool],
    isVisible: valid,
    getExecutionPolicy(_tool, args, c) {
      const target = c?.terminalMounts?.find((m) => m.ref === args.ref)
      const grant =
        target && c?.conversationId
          ? runtime.terminalSessionRegistry?.mounts.resolve(target.key, c.conversationId)
          : undefined
      return {
        summary: [{ label: '终端', value: grant?.label ?? target?.ref ?? '未挂载' }],
        requireConfirmation: c?.permissionMode === 'strict',
        riskLevel: 'read',
        allowAlways: false,
        reason: '读取本轮挂载的终端输出并发送给当前模型',
      }
    },
    async execute(_tool, args, c) {
      const mounts = runtime.terminalSessionRegistry?.mounts
      const signal = c?.sessionEndSignal
      const target = c?.terminalMounts?.find((t) => t.ref === args.ref)
      if (!valid(c) || !c?.conversationId || !mounts || !signal || !target || signal.aborted)
        throw Error('本轮未挂载该终端')
      const grant = mounts.resolve(target.key, c.conversationId)
      if (
        !grant ||
        grant.view.tabId !== target.tabId ||
        grant.session.runtime.location !== 'local' ||
        workspaceRefKey(grant.session.runtime.workspaceRef) !== c.trustedWorkspace?.workspaceKey
      )
        throw Error('终端挂载已失效，请重新挂载')
      const epoch = grant.view.epoch
      const record = await runtime.terminalSessionStore?.getSession(grant.sessionId)
      if (
        !record ||
        !sameWorkspaceIdentity(record.runtime.workspaceRef, grant.session.runtime.workspaceRef) ||
        record.runtime.location !== 'local' ||
        signal.aborted ||
        c.abortSignal?.aborted ||
        mounts.resolve(target.key, c.conversationId)?.view !== grant.view ||
        epoch !== grant.view.epoch
      )
        throw Error('终端已变化，请重新读取')
      let reader = readers.get(signal)
      if (!reader) {
        reader = new TerminalOutputReader()
        readers.set(signal, reader)
      }
      return {
        ...readMountedOutput(reader, args, record, grant.view),
        label: grant.label,
        status: record.status,
        terminalExitCode: record.exitCode,
      }
    },
  }
}
