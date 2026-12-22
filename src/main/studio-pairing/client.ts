import { posix } from 'node:path'
import { z } from 'zod'
import type { PairedDevice } from '../../shared/ipc/studio-pairing'
import {
  CodexHostClient,
  record,
  type CodexHostClientOptions,
  type CodexHostChatMethod,
  type CodexHostReadMethod,
  type CodexHostEventCursor,
  type CodexHostWorkspaceFileMethod,
} from '../codexhost/codexhost-client'
import type { CodexHostConnections } from '../codexhost/codexhost-remote-provider'
import type { CodexHostConnection } from '../codexhost/codexhost-connection-store'
import type { StudioPairing } from './pairing'

export function withStudioDevices(native: CodexHostConnections, service: StudioPairing) {
  const devices = () => service.state().devices.filter((d) => !d.incoming)
  const summary = (d: PairedDevice) => ({
    id: d.id,
    name: d.name,
    originKind: 'lan' as const,
    addedAt: 0,
    origin: 'https://' + d.id + '.studio.invalid',
  })
  const connections: CodexHostConnections = {
    list: () => [...native.list(), ...devices().map(summary)],
    get(id) {
      const device = devices().find((d) => d.id === id)
      return device
        ? { ...summary(device), studioPeer: true, token: 'studio:' + id }
        : native.get(id)
    },
  }
  return {
    connections,
    createClient: (
      connection: CodexHostConnection,
      onHostFailure?: CodexHostClientOptions['onHostFailure'],
    ) => {
      const device = devices().find((d) => d.id === connection.id)
      if (device) return new StudioClient(service, device)
      if (connection.studioPeer) throw new Error('设备已移除')
      return new CodexHostClient({ ...connection, onHostFailure })
    },
  }
}

// Keep the existing picker, workspace, preview and chat pipelines. No HTTP fallback or bearer.
class StudioClient extends CodexHostClient {
  constructor(
    private readonly pairing: StudioPairing,
    private device: PairedDevice,
  ) {
    super({
      origin: '',
      token: '',
      fetchImpl: async () => {
        throw new Error('Studio 配对不提供该操作')
      },
    })
  }
  override async manifestDetails() {
    const { id, name, root } = this.device
    const chat = !!(await this.pairing.rpc(id, 'status'))
    return {
      hostname: name,
      platform: 'Studio',
      version: '1',
      homeDir: root,
      workspaceFiles: true,
      chat,
      projects: [{ id, name: posix.basename(root), path: root, threadIds: [] }],
    }
  }
  override async startScopeThread(cwd: string) {
    return cwd
  }
  private async file(args: unknown) {
    return record(await this.pairing.rpc(this.device.id, 'file', args))
  }
  override async workspaceFiles(
    method: CodexHostWorkspaceFileMethod,
    scope: string,
    args: Record<string, unknown>,
  ) {
    try {
      return { ok: true as const, value: await this.file({ scope, method, path: args.path }) }
    } catch {
      return {
        ok: false as const,
        code: 'workspace-file/permission-denied',
        message: '文件不可用或共享已结束',
      }
    }
  }
  override async searchPaths(scope: string, q: string) {
    return z
      .array(z.string())
      .max(150)
      .parse((await this.file({ method: 'search', scope, path: '.', q })).paths)
  }
  override async readBytes(
    scope: string,
    path: string,
    limit: number,
    range?: { offset: number; length: number },
  ) {
    const offset = range?.offset ?? 0,
      length = range?.length ?? limit
    if (length > limit || length > 256 * 1024 * 1024) throw new Error()
    const data = Buffer.alloc(length)
    let meta: Record<string, unknown> | undefined
    let index = 0
    do {
      const size = Math.min(1024 * 1024, length - index)
      const part = await this.file({
        method: 'bytes',
        scope,
        path,
        offset: offset + index,
        length: size,
      })
      const bytes = Buffer.from(z.string().parse(part.data), 'base64')
      if (
        bytes.length !== size ||
        part.offset !== offset + index ||
        (meta && meta.version !== part.version)
      )
        throw new Error()
      meta = part
      bytes.copy(data, index)
      index += size
    } while (index < length)
    return { data, value: { ...meta, offset } }
  }
  override async downloadBytes(scope: string, path: string, size: number) {
    return (await this.readBytes(scope, path, size)).data
  }
  private async ai(method: string, params: unknown) {
    return record(await this.pairing.rpc(this.device.id, 'ai', { method, params }))
  }
  override async call(method: CodexHostReadMethod, params: Record<string, unknown> = {}) {
    if (method === 'codexhost/thread/ownership/list') return { ownership: [] }
    return this.ai(method, params)
  }
  override async chat(method: CodexHostChatMethod, params: Record<string, unknown>) {
    return this.ai(method, params)
  }
  override async snapshot(threadId: string) {
    return this.ai('snapshot', { threadId })
  }
  override async respond(input: Parameters<CodexHostClient['respond']>[0]) {
    await this.ai('respond', input)
  }
  override async openEvents(_cursor: CodexHostEventCursor | undefined, signal: AbortSignal) {
    let stop: (() => void) | undefined
    const encoder = new TextEncoder()
    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const close = () => {
          stop?.()
          if (controller.desiredSize !== null)
            try {
              controller.close()
            } catch {
              /* closed */
            }
        }
        signal.addEventListener('abort', close, { once: true })
        stop = await this.pairing.subscribe(this.device.id, (event) => {
          if (!event) close()
          else if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
        })
        if (signal.aborted) close()
      },
      cancel() {
        stop?.()
      },
    })
  }
}
