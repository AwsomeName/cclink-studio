import { createHash, randomUUID } from 'node:crypto'
import { chmod, copyFile, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  conversationEnvelope,
  partitionComposers,
  type RemoteDraftRequest,
  type RemoteDraftRead,
} from '../../shared/ipc/remote-conversation-drafts'
import { MAX_REMOTE_DRAFT_STORE_BYTES as MAX_STORE_BYTES } from '../../shared/ipc/remote'
import { writeRemoteDraftFile } from './remote-file-draft-store'

// Serialize reads with atomic replacements, including a rapid logout / login. No live drafts here.
export class RemoteConversationDrafts {
  private pending = Promise.resolve()
  constructor(
    private root: string,
    private localOwner: () => string | null,
    private account: () => string | null,
  ) {}
  private path(request: RemoteDraftRequest) {
    const local = this.localOwner()
    if (!local || (request.transport === 'cclink' && this.account() !== request.account))
      throw Error('远程会话草稿所属用户已变化')
    const owner = createHash('sha256')
      .update(JSON.stringify([local, request.transport === 'cclink' ? request.account : null]))
      .digest('hex')
    return join(this.root, request.transport + '-' + owner + '.json')
  }
  async access(request: RemoteDraftRequest) {
    const path = this.path(request)
    const operation = this.pending.then(async () => {
      if (this.path(request) !== path) throw Error('远程会话草稿所属用户已变化')
      if (request.snapshot) return writeRemoteDraftFile(path, JSON.stringify(request.snapshot))
      const snapshot = await this.read(path, request.transport)
      if (this.path(request) !== path) throw Error('远程会话草稿所属用户已变化')
      return snapshot
    })
    this.pending = operation.then(
      () => {},
      () => {},
    )
    return operation
  }
  private async read(
    path: string,
    transport: RemoteDraftRequest['transport'],
  ): Promise<RemoteDraftRead> {
    try {
      const info = await stat(path)
      if ((info.mode & 0o077) !== 0) await chmod(path, 0o600)
      if (info.size <= MAX_STORE_BYTES) {
        const text = await readFile(path, 'utf8')
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          /* Quarantine malformed JSON below. */
        }
        const data = conversationEnvelope.safeParse(parsed)
        if (data.success) {
          let skippedEntries = 0
          const snapshot = partitionComposers(transport, data.data.entries, () => skippedEntries++)
          if (!skippedEntries) return snapshot
          // Copy first so even a failed repair leaves the only readable original in place.
          await copyFile(path, path + '.corrupt-' + randomUUID())
          console.warn(
            '[RemoteDraftPersistence] 远程会话存档部分无效，已隔离原件',
            transport,
            skippedEntries,
          )
          await writeRemoteDraftFile(path, JSON.stringify(snapshot)).catch(() => {
            console.warn('[RemoteDraftPersistence] 暂未能写回恢复的远程会话存档')
          })
          return { ...snapshot, skippedEntries }
        }
      }
      await rename(path, path + '.corrupt-' + randomUUID())
      console.warn('[RemoteDraftPersistence] 远程会话存档无效，已隔离原件')
      return { version: 1, entries: [], skippedEntries: 1 }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return { version: 1, entries: [] }
  }
}
