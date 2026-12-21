import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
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

export type CodexHostConnection = z.infer<typeof connectionSchema> & {
  /** In-memory adapter only. Studio peers never enter this store. */
  studioPeer?: true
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
  private readonly directory: string
  private readonly filePath: string

  constructor(
    userDataPath: string,
    private readonly credentialsChanged?: (id: string) => void,
  ) {
    this.directory = join(userDataPath, 'codexhost')
    this.filePath = join(this.directory, 'connections.json')
  }

  list(): CodexHostConnectionSummary[] {
    return this.load().map(summarize)
  }

  /** Main-process only: the full record including the token. */
  get(id: string): CodexHostConnection | null {
    return this.load().find((connection) => connection.id === id) ?? null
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
    if (connections.some((connection) => connection.origin === origin)) {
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
    this.save([...connections, connection])
    return summarize(connection)
  }

  rename(id: string, name: string): CodexHostConnectionSummary {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 64) throw new Error('名称需为 1–64 个字符')
    return this.update(id, (connection) => ({ ...connection, name: trimmed }))
  }

  /** Replace the token in place, e.g. after the user regenerated it on that computer (401). */
  updateToken(id: string, token: string): CodexHostConnectionSummary {
    const trimmed = token.trim()
    if (trimmed.length < 16 || trimmed.length > 512 || /\s/.test(trimmed)) {
      throw new Error('访问令牌格式无效')
    }
    const updated = this.update(id, (connection) => ({ ...connection, token: trimmed }))
    this.credentialsChanged?.(id)
    return updated
  }

  /** Main-process only: the saved connection for this machine's device id, if any. */
  findByRemoteNodeId(remoteNodeId: string): CodexHostConnection | null {
    return this.load().find((connection) => connection.remoteNodeId === remoteNodeId) ?? null
  }

  /** Remember the device id once the machine has answered (older records lack it). */
  setRemoteNodeId(id: string, remoteNodeId: string): void {
    const current = this.get(id)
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
    const current = this.get(id)
    if (
      !current ||
      (current.remoteNodeId
        ? current.remoteNodeId !== input.remoteNodeId
        : current.origin !== origin)
    )
      throw new Error('主机身份不匹配，未修改原连接')
    if (this.load().some((connection) => connection.id !== id && connection.origin === origin)) {
      throw new Error('这个地址已经属于看板上的另一台机器')
    }
    const updated = this.update(id, (connection) => ({
      ...connection,
      origin,
      token,
      ...(input.remoteNodeId ? { remoteNodeId: input.remoteNodeId } : {}),
    }))
    this.credentialsChanged?.(id)
    return updated
  }

  remove(id: string): boolean {
    const connections = this.load()
    const next = connections.filter((connection) => connection.id !== id)
    if (next.length === connections.length) return false
    this.save(next)
    this.credentialsChanged?.(id)
    return true
  }

  private update(
    id: string,
    change: (connection: CodexHostConnection) => CodexHostConnection,
  ): CodexHostConnectionSummary {
    const connections = this.load()
    const index = connections.findIndex((connection) => connection.id === id)
    if (index < 0) throw new Error('找不到这台主机')
    const updated = change(connections[index])
    this.save(
      connections.map((connection, position) => (position === index ? updated : connection)),
    )
    return summarize(updated)
  }

  private load(): CodexHostConnection[] {
    if (!existsSync(this.filePath)) return []
    try {
      const parsed = fileSchema.parse(JSON.parse(readFileSync(this.filePath, 'utf8')))
      chmodSync(this.filePath, 0o600)
      return parsed.connections
    } catch {
      this.quarantine()
      return []
    }
  }

  private save(connections: CodexHostConnection[]): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    chmodSync(this.directory, 0o700)
    const temporaryPath = join(this.directory, `.connections.${process.pid}.${randomUUID()}.tmp`)
    const body = `${JSON.stringify(fileSchema.parse({ schemaVersion: 1, connections }), null, 2)}\n`
    let descriptor: number | null = null
    try {
      descriptor = openSync(temporaryPath, 'wx', 0o600)
      writeFileSync(descriptor, body, 'utf8')
      fsyncSync(descriptor)
      closeSync(descriptor)
      descriptor = null
      renameSync(temporaryPath, this.filePath)
      chmodSync(this.filePath, 0o600)
    } catch (error) {
      if (descriptor !== null) closeSync(descriptor)
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
      throw error
    }
  }

  /** Keep an unreadable file for inspection instead of silently overwriting it. */
  private quarantine(): void {
    try {
      renameSync(this.filePath, `${this.filePath}.invalid-${Date.now()}`)
    } catch {
      // A missing or locked file simply stays unreadable; callers see an empty list.
    }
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
