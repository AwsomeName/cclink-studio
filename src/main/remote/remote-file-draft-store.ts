import { sameRemoteWorkspace, isRemotePathWithin } from '../../shared/remote-file-path'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  MAX_REMOTE_DRAFT_STORE_BYTES as MAX_STORE_BYTES,
  MAX_REMOTE_DRAFT_TEXT_BYTES as MAX_TEXT_BYTES,
  type RemoteFileDraft,
} from '../../shared/ipc/remote'
import { remoteMutationIdentityError } from '../../shared/remote-mutation-identity'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'

const MAX_DRAFTS = 100

export class RemoteFileDraftStore {
  private drafts = new Map<string, RemoteFileDraft>()
  private load?: Promise<void>
  private writes = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async get(ref: RemoteWorkspaceRef, path: string): Promise<RemoteFileDraft | null> {
    await this.ensureLoaded()
    return this.drafts.get(key(ref, path)) ?? null
  }

  async save(draft: RemoteFileDraft): Promise<void> {
    await this.ensureLoaded()
    if (!sanitizeDraft({ ...draft })) throw Error('草稿内容无效或超过 2 MiB')
    const next = new Map(this.drafts)
    next.set(key(draft.ref, draft.path), { ...draft, updatedAt: Date.now() })
    await this.persist(next)
  }

  async delete(ref: RemoteWorkspaceRef, path: string): Promise<void> {
    await this.ensureLoaded()
    if (this.drafts.delete(key(ref, path))) await this.persist()
  }

  async deletePrefix(ref: RemoteWorkspaceRef, pathPrefix: string): Promise<void> {
    await this.ensureLoaded()
    let changed = false
    for (const [draftKey, draft] of this.drafts) {
      if (sameRemoteWorkspace(draft.ref, ref) && isRemotePathWithin(draft.path, pathPrefix)) {
        this.drafts.delete(draftKey)
        changed = true
      }
    }
    if (changed) await this.persist()
  }

  async rebasePrefix(ref: RemoteWorkspaceRef, oldPrefix: string, newPrefix: string): Promise<void> {
    await this.ensureLoaded()
    const next = new Map(this.drafts)
    const rebased: RemoteFileDraft[] = []
    for (const [draftKey, draft] of this.drafts) {
      if (!sameRemoteWorkspace(draft.ref, ref) || !isRemotePathWithin(draft.path, oldPrefix))
        continue
      next.delete(draftKey)
      rebased.push({
        ...draft,
        path: `${newPrefix}${draft.path.slice(oldPrefix.length)}`,
        pendingMutation: undefined,
        updatedAt: Date.now(),
      })
    }
    for (const draft of rebased) next.set(key(draft.ref, draft.path), draft)
    if (rebased.length) await this.persist(next)
  }

  private ensureLoaded(): Promise<void> {
    return (this.load ??= this.loadFromDisk())
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const info = await stat(this.filePath)
      if (info.size > MAX_STORE_BYTES) throw new Error('远程草稿文件超过安全大小限制')
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as { drafts?: unknown }
      if (!Array.isArray(parsed.drafts)) return
      for (const value of parsed.drafts.slice(-MAX_DRAFTS)) {
        const draft = sanitizeDraft(value)
        if (draft) this.drafts.set(key(draft.ref, draft.path), draft)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      const quarantine = `${this.filePath}.corrupt-${Date.now()}`
      await rename(this.filePath, quarantine).catch(() => undefined)
      console.warn('[CCLink Studio] 远程草稿状态损坏，已隔离:', error)
    }
  }

  private persist(next = this.drafts): Promise<void> {
    // Never acknowledge a snapshot that the next launch would quarantine or silently truncate.
    if (next.size > MAX_DRAFTS) throw Error('远程草稿已达上限，请先保存或清理其他草稿')
    const snapshot = JSON.stringify({ version: 1, drafts: [...next.values()] }, null, 2)
    if (Buffer.byteLength(snapshot) > MAX_STORE_BYTES) throw Error('远程草稿总量超过 16 MiB')
    this.drafts = next
    const write = this.writes
      .catch(() => undefined)
      .then(() => writeRemoteDraftFile(this.filePath, snapshot))
    this.writes = write
    return write
  }
}

function sanitizeDraft(value: unknown): RemoteFileDraft | null {
  if (!value || typeof value !== 'object') return null
  const draft = value as Partial<RemoteFileDraft>
  if (
    !draft.ref ||
    draft.ref.transport !== 'cclink' ||
    typeof draft.ref.endpointId !== 'string' ||
    typeof draft.ref.workspaceId !== 'string' ||
    typeof draft.ref.path !== 'string' ||
    typeof draft.path !== 'string' ||
    typeof draft.content !== 'string' ||
    typeof draft.savedContent !== 'string' ||
    typeof draft.sha256 !== 'string' ||
    typeof draft.updatedAt !== 'number' ||
    Buffer.byteLength(draft.content, 'utf8') > MAX_TEXT_BYTES ||
    Buffer.byteLength(draft.savedContent, 'utf8') > MAX_TEXT_BYTES
  )
    return null
  const pending = draft.pendingMutation
  if (
    pending &&
    (typeof pending.sessionId !== 'string' ||
      typeof pending.expectedSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(pending.expectedSha256) ||
      remoteMutationIdentityError(pending) !== null)
  ) {
    delete draft.pendingMutation
  }
  return draft as RemoteFileDraft
}

function key(ref: RemoteWorkspaceRef, path: string): string {
  return JSON.stringify([ref.transport, ref.endpointId, ref.workspaceId, ref.path, path])
}

export async function writeRemoteDraftFile(filePath: string, snapshot: string) {
  if (Buffer.byteLength(snapshot) > MAX_STORE_BYTES) throw Error('远程草稿总量超过 16 MiB')
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(filePath), `.remote-drafts.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, snapshot, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(temporary, filePath)
    await chmod(filePath, 0o600)
  } finally {
    await rm(temporary, { force: true })
  }
}
