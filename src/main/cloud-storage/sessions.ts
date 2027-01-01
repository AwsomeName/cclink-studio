import type { CredentialService } from '../credentials/credential-service'
import { CredentialStoreError } from '../credentials/plaintext-credential-store'
import { DriveError } from './errors'
import { driveCredentialId } from './google/connection'
import { sessionUri } from './google/transfer-http'
import { prefix, type Job, type Worker } from './job'

export class UploadSessions {
  constructor(private credentials: CredentialService) {}
  read(j: Job) {
    if (!j.credentialRef) return
    const record = this.credentials.resolveCredential(j.credentialRef)
    const connection = this.credentials.resolveCredential(driveCredentialId)
    // Preserve legacy checkpoints only until the next successful authorization.
    if (connection?.refreshToken && record?.uri && record.grantId === connection.grantId) {
      try {
        return sessionUri(record.uri)
      } catch {
        return undefined
      }
    }
  }
  async bind(worker: Worker, uri: string) {
    const id = prefix + worker.current().taskId
    const grantId = this.credentials.resolveCredential(driveCredentialId)?.grantId
    try {
      await this.credentials.setCredential({
        id,
        kind: 'generic',
        fields: { uri: sessionUri(uri), ...(grantId ? { grantId } : {}) },
      })
    } catch (e) {
      if (
        e instanceof CredentialStoreError &&
        (e.code === 'FILE_TOO_LARGE' ||
          (e.code === 'INVALID_FILE' && this.credentials.getStatus().configuredCount >= 256))
      )
        throw new DriveError('credential_capacity')
      throw new DriveError('credential_conflict')
    }
    try {
      worker.save({ credentialRef: id })
    } catch (e) {
      await this.remove(id)
      throw e
    }
  }
  async remove(id?: string) {
    if (id?.startsWith(prefix) && this.credentials.resolveCredential(id))
      await this.credentials.removeCredential(id)
  }
  async reconcile(live: Set<string>) {
    for (const { id } of this.credentials.listMetadata()) {
      if (id.startsWith(prefix) && !live.has(id)) await this.remove(id)
    }
  }
}
