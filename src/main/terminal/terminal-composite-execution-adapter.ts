import { terminalRuntimeMatchesWorkspace, type TerminalBackend } from '../../shared/terminal'
import type {
  TerminalCloseIntent,
  TerminalExecutionAdapter,
  TerminalExecutionEventListener,
  TerminalSize,
  TerminalStartInput,
  TerminalStartResult,
  TerminalWriteInput,
} from './terminal-execution-adapter'

export interface CompositeTerminalExecutionAdapterOptions {
  local: TerminalExecutionAdapter
  remote?: TerminalExecutionAdapter
  codexhost?: TerminalExecutionAdapter & { invalidate(machineId?: string): void }
}

export class CompositeTerminalExecutionAdapter implements TerminalExecutionAdapter {
  readonly backend: TerminalBackend = 'custom'

  private readonly sessionAdapters = new Map<string, TerminalExecutionAdapter>()
  private readonly listeners = new Set<TerminalExecutionEventListener>()
  private readonly unbind: (() => void)[] = []

  constructor(private readonly options: CompositeTerminalExecutionAdapterOptions) {
    this.bindAdapter(options.local)
    if (options.remote) this.bindAdapter(options.remote)
    if (options.codexhost) this.bindAdapter(options.codexhost)
  }

  invalidateCodexHost(machineId: string): void {
    this.options.codexhost?.invalidate(machineId)
  }

  dispose(): void {
    for (const off of this.unbind.splice(0)) off()
    this.listeners.clear()
    this.sessionAdapters.clear()
    for (const adapter of Object.values(this.options)) adapter?.dispose?.()
  }

  async start(input: TerminalStartInput): Promise<TerminalStartResult> {
    const adapter = this.resolveStartAdapter(input)
    const existing = this.sessionAdapters.get(input.sessionId)
    if (existing && existing !== adapter) throw new Error('不能更换 Terminal 所属的执行后端')
    this.sessionAdapters.set(input.sessionId, adapter)
    try {
      return await adapter.start(input)
    } catch (error) {
      if (!existing && this.sessionAdapters.get(input.sessionId) === adapter)
        this.sessionAdapters.delete(input.sessionId)
      throw error
    }
  }

  async write(input: TerminalWriteInput): Promise<void> {
    await this.resolveSessionAdapter(input.sessionId).write(input)
  }

  async resize(sessionId: string, size: TerminalSize): Promise<void> {
    await this.resolveSessionAdapter(sessionId).resize(sessionId, size)
  }

  async terminate(sessionId: string, intent?: TerminalCloseIntent): Promise<void> {
    const adapter = this.resolveSessionAdapter(sessionId)
    if (intent === 'detach' && adapter !== this.options.codexhost)
      throw new Error('此终端不支持关闭只读视图')
    await adapter.terminate(sessionId, intent)
    this.sessionAdapters.delete(sessionId)
  }

  onEvent(listener: TerminalExecutionEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private bindAdapter(adapter: TerminalExecutionAdapter): void {
    this.unbind.push(
      adapter.onEvent((event) => {
        if (this.sessionAdapters.get(event.sessionId) !== adapter) return
        for (const listener of this.listeners) listener(event)
        if (event.kind === 'exit' || event.kind === 'error') {
          this.sessionAdapters.delete(event.sessionId)
        }
      }),
    )
  }

  private resolveStartAdapter(input: TerminalStartInput): TerminalExecutionAdapter {
    if (!terminalRuntimeMatchesWorkspace(input.runtime)) throw new Error('Terminal 目标不匹配')
    if (input.runtime.location === 'remote') {
      const adapter =
        input.runtime.transport === 'codexhost' ? this.options.codexhost : this.options.remote
      if (!adapter) throw new Error('远程 Terminal 执行后端未就绪')
      return adapter
    }
    return this.options.local
  }

  private resolveSessionAdapter(sessionId: string): TerminalExecutionAdapter {
    const adapter = this.sessionAdapters.get(sessionId)
    if (!adapter) throw new Error('Terminal session 不存在或尚未启动')
    return adapter
  }
}
