import type { CloudStatus, ConnectionInput } from '../../../shared/cloud-storage'
import type { CredentialService } from '../../credentials/credential-service'
import { CredentialStoreError } from '../../credentials/plaintext-credential-store'
import { DriveError } from '../errors'
import type { StorageStore } from '../store'
import type { CloudStorageProvider, Identity } from '../provider'
import { exchange } from './http'
import { authorize, type Client } from './oauth'
import { DriveProvider } from './drive-provider'

export const driveCredentialId = 'extension:google-drive:default'
const id = driveCredentialId
type Session = { access: string; expires: number; identity: Identity }
type RecordFields = Client & { refreshToken?: string; grantId?: string }
export class Connection {
  private generation = Date.now()
  private session?: Session
  private refreshing?: Promise<Session>
  private lifetime = new AbortController()
  private authorizing?: AbortController
  private busy?: symbol
  private closed = false
  private writing = false
  private offline = false
  private blocked?: DriveError
  private unsubscribe: () => void
  constructor(
    private credentials: CredentialService,
    private store: StorageStore,
    private changed: () => void,
  ) {
    this.unsubscribe = credentials.onMutation((ids) => {
      if (!ids || (ids.includes(id) && !this.writing)) this.reset()
    })
  }
  get revision() {
    return this.generation
  }
  private reset() {
    this.generation++
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.authorizing?.abort()
    this.session = undefined
    this.refreshing = undefined
    this.blocked = undefined
    this.offline = false
    this.changed()
  }
  stop() {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    this.reset()
  }
  check(revision: number) {
    if (this.closed || revision !== this.generation) throw new DriveError('stale')
    if (
      this.credentials.getStatus().status !== 'ready' ||
      this.credentials.getMutationState(id).pending
    )
      throw new DriveError('credential_conflict')
  }
  private fields(): RecordFields | undefined {
    this.check(this.generation)
    const record = this.credentials.resolveCredential(id)
    if (!record?.clientId || !record.clientSecret) return
    return {
      clientId: record.clientId,
      clientSecret: record.clientSecret,
      refreshToken: record.refreshToken,
      grantId: record.grantId,
    }
  }
  status(): CloudStatus {
    const { alias, rootName, rootId } = this.store.profile()
    const configured = this.fields()
    const identity = this.session?.identity
    return {
      connectionId: 'default',
      revision: this.generation,
      alias,
      rootName,
      configured: !!configured,
      hasToken: !!configured?.refreshToken,
      authorized: !!configured?.refreshToken && !this.blocked,
      connected: !!identity,
      authorizing: !!this.authorizing,
      state:
        this.offline || this.blocked
          ? 'degraded'
          : identity
            ? 'ready'
            : configured
              ? 'degraded'
              : 'unavailable',
      reason:
        this.blocked?.message ?? (this.offline ? new DriveError('offline').message : undefined),
      email: identity?.email,
      usage: identity?.usage,
      limit: identity?.limit,
      rootId: (identity && rootId) || undefined,
    }
  }
  private async write(
    revision: number,
    { clientId, clientSecret, refreshToken, grantId }: RecordFields,
  ) {
    this.check(revision)
    this.writing = true
    try {
      await this.credentials.setCredential({
        id,
        kind: 'generic',
        fields: {
          clientId,
          clientSecret,
          ...(refreshToken ? { refreshToken } : {}),
          ...(grantId ? { grantId } : {}),
        },
      })
    } catch (e) {
      if (
        e instanceof CredentialStoreError &&
        (e.code === 'FILE_TOO_LARGE' ||
          (e.code === 'INVALID_FILE' && this.credentials.getStatus().configuredCount >= 256))
      ) {
        const error = new DriveError('credential_capacity')
        if (!this.session) this.blocked = error
        throw error
      }
      throw new DriveError('credential_conflict')
    } finally {
      this.writing = false
    }
    this.check(revision)
  }
  async manage(input: ConnectionInput) {
    this.check(input.revision)
    if (input.action === 'cancelAuth') {
      this.authorizing?.abort()
      return
    }
    if (input.action === 'disconnect' && this.authorizing && !this.writing) {
      this.authorizing.abort()
      this.authorizing = undefined
    } else if (this.busy || this.writing) throw new DriveError('busy')
    if (input.action === 'verify') {
      await this.use(async (provider) => {
        const identity = await provider.identity()
        if (this.session?.identity.accountKey !== identity.accountKey) throw new DriveError('stale')
        this.session.identity = identity
      })
      this.changed()
      return
    }
    const owner = (this.busy = Symbol())
    try {
      const saved = this.fields()
      if (input.action === 'disconnect') {
        this.reset()
        if (saved)
          await this.write(this.generation, {
            clientId: saved.clientId,
            clientSecret: saved.clientSecret,
          })
        return
      }
      if (input.action !== 'authorize' && input.action !== 'configure') throw new DriveError('auth')
      const client = input.client ?? saved
      if (!client) throw new DriveError('not_connected')
      const profile = this.store.profile()
      const next = {
        ...profile,
        alias: input.alias,
        rootName: input.rootName,
        rootId: profile.rootName === input.rootName ? profile.rootId : null,
      }
      let session: Session | undefined
      if (input.action === 'authorize') {
        const auth = (this.authorizing = new AbortController())
        this.changed()
        const token = await authorize(client, auth.signal)
        if (auth.signal.aborted) throw new DriveError('cancelled')
        this.check(input.revision)
        const identity = await new DriveProvider(token.access, auth.signal).identity()
        if (auth.signal.aborted) throw new DriveError('cancelled')
        if (identity.accountKey !== profile.accountKey) next.rootId = null
        next.accountKey = identity.accountKey
        this.authorizing = undefined
        await this.write(input.revision, {
          ...client,
          refreshToken: token.refresh,
          grantId: crypto.randomUUID(),
        })
        session = { access: token.access, expires: token.expires, identity }
      } else if (input.client) {
        if (saved?.refreshToken) throw new DriveError('busy')
        await this.write(input.revision, client)
      } else session = this.session
      this.reset()
      this.store.save(next)
      this.session = session
    } finally {
      // A disconnect can supersede an in-flight login. A late callback must
      // not clear the next login's cancellation handle.
      if (this.busy === owner) {
        this.busy = undefined
        this.authorizing = undefined
        this.changed()
      }
    }
  }
  private async renew(revision: number): Promise<Session> {
    const fields = this.fields()
    if (!fields?.refreshToken) throw new DriveError('not_connected')
    const signal = this.lifetime.signal
    const token = await exchange(
      {
        client_id: fields.clientId,
        client_secret: fields.clientSecret,
        refresh_token: fields.refreshToken,
        grant_type: 'refresh_token',
      },
      signal,
    )
    this.check(revision)
    const identity = await new DriveProvider(token.access, signal).identity()
    this.check(revision)
    if (identity.accountKey !== this.store.profile().accountKey)
      throw new DriveError('invalid_grant')
    if (token.refresh && token.refresh !== fields.refreshToken)
      await this.write(revision, { ...fields, refreshToken: token.refresh })
    this.check(revision)
    this.session = { access: token.access, expires: token.expires, identity }
    this.changed()
    return this.session
  }
  private async current(revision: number, expired?: Session) {
    this.check(revision)
    if (this.blocked) throw this.blocked
    if (this.session && this.session !== expired && this.session.expires > Date.now() + 60000)
      return this.session
    if (!this.refreshing)
      this.refreshing = this.renew(revision).finally(() => {
        if (revision === this.generation) this.refreshing = undefined
      })
    return this.refreshing
  }
  async use<T>(operation: (provider: CloudStorageProvider) => Promise<T>, signal?: AbortSignal) {
    const revision = this.generation
    const active = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal
    const run = async (session: Session) => {
      this.check(revision)
      if (active.aborted) throw new DriveError('cancelled')
      const result = await operation(new DriveProvider(session.access, active))
      this.check(revision)
      if (active.aborted) throw new DriveError('cancelled')
      if (this.offline) {
        this.offline = false
        this.changed()
      }
      return result
    }
    try {
      const session = await this.current(revision)
      try {
        return await run(session)
      } catch (e) {
        if (!(e instanceof DriveError && e.code === 'invalid_grant')) throw e
        return await run(await this.current(revision, session))
      }
    } catch (e) {
      if (
        revision === this.generation &&
        e instanceof DriveError &&
        e.code === 'offline' &&
        !this.offline
      ) {
        this.offline = true
        this.changed()
      }
      if (
        revision === this.generation &&
        e instanceof DriveError &&
        ['invalid_grant', 'scope', 'credential_capacity'].includes(e.code)
      ) {
        this.reset()
        this.blocked = e
        this.changed()
      }
      throw e
    }
  }
}
