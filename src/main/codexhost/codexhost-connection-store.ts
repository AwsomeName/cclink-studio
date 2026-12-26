import { CodexHostRoutes } from './codexhost-routes'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync } from 'node:fs'
import { writePrivateJson } from './private-json-file'
import { RelayV2Transport } from './relay-v2-transport'
import { join } from 'node:path'
import { z } from 'zod'
import { parseCodexHostOrigin, type CodexHostOriginKind } from './codexhost-origin'

/**
 * Sole owner of CodexHost connection settings (address + access token).
 *
 * Tokens are persisted in a 0600 file inside a 0700 directory (NO_SYSTEM_KEYCHAIN).
 * Callers outside the main process only receive {@link CodexHostConnectionSummary}.
 * Keep tokens out of renderer state, logs and diagnostics.
 */
const MAX_CONNECTIONS = 32

const connectionSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(64),
    origin: z.string().min(1).max(512),
    token: z.string().min(16).max(512),
    addedAt: z.number().int().nonnegative(),
    /** The machine's own device id (`manifest.nodeId`): the same computer under another address. */
    remoteNodeId: z.string().min(1).max(128).optional(),
  })
  .strict()

const fileSchema = z
  .object({
    schemaVersion: z.literal(1),
    connections: z.array(connectionSchema).max(MAX_CONNECTIONS),
  })
  .strict()

// A user can fill each partition independently by running an older Studio.
const combinedSchema = fileSchema.extend({
  connections: z
    .array(connectionSchema)
    .max(MAX_CONNECTIONS * 2)
    .refine((rows) => {
      const relayCount = rows.filter((row) => row.origin.startsWith('relay-v2:')).length
      return relayCount <= MAX_CONNECTIONS && rows.length - relayCount <= MAX_CONNECTIONS
    }),
})

export type CodexHostConnection = z.infer<typeof connectionSchema> & {
  /** In-memory adapter only. Studio peers never enter this store. */
  routePending?: boolean
  fetchImpl?: typeof fetch
  checkPeer?: (signal: AbortSignal) => Promise<void>
  studioPeer?: true
  relayTransport?: RelayV2Transport
}

export interface CodexHostConnectionSummary {
  id: string
  name: string
  origin: string
  originKind: CodexHostOriginKind
  addedAt: number
}

export interface AddCodexHostConnectionInput {
  name: string
  origin: string
  token: string
  remoteNodeId?: string
}

export class CodexHostConnectionStore {
  readonly routes: CodexHostRoutes
  private readonly relayFile: string
  private readonly rollbackFile: string
  private readonly transports = new Map<
    string,
    { origin: string; token: string; transport: RelayV2Transport }
  >()
  private readonly directory: string
  private readonly filePath: string
  private readonly changeListeners = new Set<() => void>()

  constructor(
    userDataPath: string,
    private readonly credentialsChanged?: (id: string) => void,
    private readonly busy?: (id: string) => boolean,
  ) {
    this.directory = join(userDataPath, 'codexhost')
    this.routes = new CodexHostRoutes(this, this.directory)
    this.filePath = join(this.directory, 'connections.json')
    this.relayFile = join(this.directory, 'connections-relay-v2.json')
    this.rollbackFile = join(this.directory, 'connection-switch.json')
  }

  onDidChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(): void {
    for (const listener of this.changeListeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[CodexHostConnectionStore] 变更监听器异常:', error)
      }
    }
  }

  list(): CodexHostConnectionSummary[] {
    return this.load().map((base) => summarize(this.routes.resolve(base)))
  }

  /**
   * Persisted primary connections without runtime route failover overrides.
   * Used by declarative settings sync so automatic LAN/Relay switching never drifts disk state.
   */
  listPersisted(): CodexHostConnectionSummary[] {
    return this.load().map((base) => summarize(base))
  }

  /**
   * Whether `origin` (with matching `originKind`) already belongs to this machine's persisted
   * primary connection or verified multi-route book.
   */
  isKnownOrigin(id: string, origin: string, originKind?: CodexHostOriginKind): boolean {
    const base = this.load().find((row) => row.id === id)
    if (!base || !this.routes.isKnownRoute(base, origin)) return false
    if (originKind !== undefined) {
      try {
        return parseCodexHostOrigin(origin).kind === originKind
      } catch {
        return false
      }
    }
    return true
  }

  otherOwner(id: string, origin: string) {
    return this.load().some((other) => other.id !== id && this.routes.includes(other, origin))
  }

  owner(origin: string) {
    return this.load().find((other) => this.routes.includes(other, origin))
  }

  addresses(id: string) {
    const base = this.load().find((row) => row.id === id)
    return base ? this.routes.summary(base) : undefined
  }

  /** Main-process only: the full record including the token. */
  get(id: string): CodexHostConnection | null {
    const base = this.primary(id)
    return base ? this.routes.resolve(base) : null
  }

  primary(id: string): CodexHostConnection | null {
    const record = this.load().find((connection) => connection.id === id)
    if (!record) return null
    if (!record.origin.startsWith('relay-v2:')) return record
    const cached = this.transports.get(id)
    if (!cached || cached.origin !== record.origin || cached.token !== record.token) {
      cached?.transport.dispose()
      this.transports.set(id, {
        origin: record.origin,
        token: record.token,
        transport: new RelayV2Transport(record.origin, record.token),
      })
    }
    return { ...record, relayTransport: this.transports.get(id)!.transport }
  }

  dispose() {
    this.routes.dispose()
    for (const { transport } of this.transports.values()) transport.dispose()
    this.transports.clear()
  }

  private changed(id: string) {
    this.transports.get(id)?.transport.dispose()
    this.transports.delete(id)
    this.routes.reset(id, !this.load().some((row) => row.id === id))
    this.credentialsChanged?.(id)
  }

  add(input: AddCodexHostConnectionInput): CodexHostConnectionSummary {
    const name = input.name.trim()
    const token = input.token.trim()
    if (!name || name.length > 64) throw new Error('名称需为 1–64 个字符')
    if (token.length < 16 || token.length > 512 || /\s/.test(token)) {
      throw new Error('访问令牌格式无效')
    }
    const { origin } = parseCodexHostOrigin(input.origin)
    const connections = this.load()
    if (connections.some((connection) => this.routes.includes(connection, origin))) {
      throw new Error('这个地址已经添加过')
    }
    if (connections.length >= MAX_CONNECTIONS) throw new Error(`最多添加 ${MAX_CONNECTIONS} 台主机`)
    const connection: CodexHostConnection = {
      id: randomUUID(),
      name,
      origin,
      token,
      addedAt: Date.now(),
      ...(input.remoteNodeId ? { remoteNodeId: input.remoteNodeId } : {}),
    }
    this.save(connections, [...connections, connection])
    return summarize(connection)
  }

  rename(id: string, name: string): CodexHostConnectionSummary {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 64) throw new Error('名称需为 1–64 个字符')
    return this.update(id, (connection) => ({ ...connection, name: trimmed }))
  }

  renameFromDeclarativeSync(id: string, name: string): boolean {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 64) throw new Error('名称需为 1–64 个字符')
    const current = this.primary(id)
    if (!current) throw new Error('找不到这台主机')
    if (current.name === trimmed) return false
    this.update(id, (connection) => ({ ...connection, name: trimmed }), false)
    return true
  }

  /** Replace the token in place, e.g. after the user regenerated it on that computer (401). */
  updateToken(id: string, token: string): CodexHostConnectionSummary {
    const trimmed = token.trim()
    if (trimmed.length < 16 || trimmed.length > 512 || /\s/.test(trimmed)) {
      throw new Error('访问令牌格式无效')
    }
    const updated = this.update(id, (connection) => ({ ...connection, token: trimmed }))
    this.changed(id)
    return updated
  }

  /** Main-process only: the saved connection for this machine's device id, if any. */
  findByRemoteNodeId(remoteNodeId: string): CodexHostConnection | null {
    return this.load().find((connection) => connection.remoteNodeId === remoteNodeId) ?? null
  }

  /** Remember the device id once the machine has answered (older records lack it). */
  setRemoteNodeId(id: string, remoteNodeId: string): void {
    const current = this.primary(id)
    if (!current || current.remoteNodeId) return
    this.update(id, (connection) => ({ ...connection, remoteNodeId }))
  }

  /**
   * Replace address and token in place (new link after the token was regenerated or the machine
   * was reached another way). Keeps the card's id and name.
   */
  replaceConnection(
    id: string,
    input: { origin: string; token: string; remoteNodeId?: string },
  ): CodexHostConnectionSummary {
    const token = input.token.trim()
    if (token.length < 16 || token.length > 512 || /\s/.test(token)) {
      throw new Error('访问令牌格式无效')
    }
    const { origin } = parseCodexHostOrigin(input.origin)
    const current = this.primary(id)
    if (
      !current ||
      (current.remoteNodeId
        ? current.remoteNodeId !== input.remoteNodeId
        : current.origin !== origin)
    )
      throw new Error('主机身份不匹配，未修改原连接')
    if (this.otherOwner(id, origin)) {
      throw new Error('这个地址已经属于看板上的另一台机器')
    }
    if (
      (current.origin.startsWith('relay-v2:') || origin.startsWith('relay-v2:')) &&
      this.busy?.(id)
    )
      throw new Error('这台主机还有正在进行的对话或审批，结束后再更新连接。')
    if (origin !== current.origin && this.routes.replaceExtra(current, origin, token))
      return summarize({ ...current, origin })
    const updated = this.update(id, (connection) => ({
      ...connection,
      origin,
      token,
      ...(input.remoteNodeId ? { remoteNodeId: input.remoteNodeId } : {}),
    }))
    this.changed(id)
    return updated
  }

  remove(id: string): boolean {
    const connections = this.load()
    const next = connections.filter((connection) => connection.id !== id)
    if (next.length === connections.length) return false
    this.save(connections, next)
    this.changed(id)
    return true
  }

  private update(
    id: string,
    change: (connection: CodexHostConnection) => CodexHostConnection,
    notify = true,
  ): CodexHostConnectionSummary {
    const connections = this.load()
    const index = connections.findIndex((connection) => connection.id === id)
    if (index < 0) throw new Error('找不到这台主机')
    const updated = change(connections[index])
    this.save(
      connections,
      connections.map((connection, position) => (position === index ? updated : connection)),
      notify,
    )
    return summarize(updated)
  }

  private partition(path: string, relay: boolean): CodexHostConnection[] {
    if (!existsSync(path)) return []
    const data = readFileSync(path, 'utf8')
    chmodSync(path, 0o600)
    try {
      const { connections } = fileSchema.parse(JSON.parse(data))
      for (const c of connections) {
        if (
          (parseCodexHostOrigin(c.origin).kind === 'relay-v2') !== relay ||
          (relay && !c.remoteNodeId)
        )
          throw new Error()
      }
      return connections
    } catch {
      renameSync(path, path + '.invalid-' + randomUUID())
      return []
    }
  }

  private recoverSwitch() {
    // An interrupted cross-format switch rolls back before any card is used.
    if (existsSync(this.rollbackFile)) {
      const previous = combinedSchema.parse(JSON.parse(readFileSync(this.rollbackFile, 'utf8')))
      this.writePartition(previous.connections, false)
      this.writePartition(previous.connections, true)
      unlinkSync(this.rollbackFile)
    }
  }

  private load(): CodexHostConnection[] {
    this.recoverSwitch()
    const direct = this.partition(this.filePath, false)
    const relay = this.partition(this.relayFile, true)
    const all = [...direct, ...relay]
    // A v1-only Studio can add the same machine again. Keep the explicit v1
    // addition, without silently rebinding the v2 card or reviving it on removal.
    // If the card ID itself is ambiguous neither record may inherit its projects.
    const conflicts = all.filter(
      (card) =>
        all.some((other) => other !== card && other.id === card.id) ||
        (card.origin.startsWith('relay-v2:') &&
          direct.some((other) => other.remoteNodeId === card.remoteNodeId)),
    )
    if (!conflicts.length) return all
    const valid = all.filter((card) => !conflicts.includes(card))
    writePrivateJson(this.relayFile + '.invalid-' + randomUUID(), {
      schemaVersion: 1,
      connections: conflicts,
    })
    this.save(all, valid)
    for (const id of new Set(conflicts.map((card) => card.id))) this.changed(id)
    return valid
  }

  private writePartition(all: CodexHostConnection[], relay: boolean) {
    const connections = all.filter((c) => c.origin.startsWith('relay-v2:') === relay)
    writePrivateJson(relay ? this.relayFile : this.filePath, { schemaVersion: 1, connections })
  }

  private save(
    before: CodexHostConnection[],
    connections: CodexHostConnection[],
    notify = true,
  ): void {
    const result = combinedSchema.safeParse({ schemaVersion: 1, connections })
    if (!result.success) throw new Error('主机连接配置无效')
    for (const c of connections) {
      if (c.origin.startsWith('relay-v2:') && !c.remoteNodeId)
        throw new Error('Relay v2 主机未提供设备标识')
      if (
        c.remoteNodeId &&
        !before.some(
          (old) =>
            old.id === c.id && old.remoteNodeId === c.remoteNodeId && old.origin === c.origin,
        ) &&
        connections.some((other) => other.id !== c.id && other.remoteNodeId === c.remoteNodeId)
      )
        throw new Error('这台主机已经添加过')
    }
    // Keep legacy files byte-for-byte intact when only the other partition changed.
    const changed = [false, true].filter((relay) => {
      const part = (items: CodexHostConnection[]) =>
        items.filter((c) => c.origin.startsWith('relay-v2:') === relay)
      return JSON.stringify(part(before)) !== JSON.stringify(part(result.data.connections))
    })
    if (changed.length > 1)
      writePrivateJson(this.rollbackFile, { schemaVersion: 1, connections: before })
    try {
      for (const relay of changed) this.writePartition(result.data.connections, relay)
      if (changed.length > 1) unlinkSync(this.rollbackFile)
    } catch {
      if (changed.length > 1) this.recoverSwitch()
      throw new Error('连接未能保存，请检查本地存储')
    }
    if (notify && changed.length > 0) this.notifyChanged()
  }
}

function summarize(connection: CodexHostConnection): CodexHostConnectionSummary {
  return {
    id: connection.id,
    name: connection.name,
    origin: connection.origin,
    originKind: parseCodexHostOrigin(connection.origin).kind,
    addedAt: connection.addedAt,
  }
}
