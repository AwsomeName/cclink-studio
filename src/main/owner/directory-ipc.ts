import { shell } from 'electron'
import { ownerDirectoryIpc } from '../../shared/ipc/owner-directory'
import { ownerSourceIpc } from '../../shared/ipc/owner-source'
import type { AskFileRead, OwnerSourceFiles } from './source-files'
import {
  findSourceFiles,
  readSourceExcerpt,
  type OwnerSourceDirectories,
} from './source-directories'
import { ownerPreferencesIpc } from '../../shared/ipc/owner-preferences'
import type { OwnerPreferences } from './owner-preferences'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import {
  DeskRevisionNeedsPause,
  CrossWorkspaceReassignError,
  type AffairDirectoryService,
} from './affair-directory'
import type { Affair } from '../../shared/owner/affair'
export function registerOwnerDirectories(
  guard: TrustedRendererGuard,
  service: AffairDirectoryService,
  /** Stops the affair's runs in flight when the user pauses its Owner. */
  stopRuns: (affairId: string) => Promise<void> = async () => {},
  /** Every affair record a command saved, so the Owner runtime's cache stays current. */
  saved: (a: Affair) => void = () => {},
  initialProfiles?: Promise<unknown>,
  pickWriteDirectory?: (id: string) => Promise<string | null>,
  resumeWork?: (id: string) => void,
  serializeDecision: (id: string, decide: () => Promise<Affair>) => Promise<Affair> = (
    _id,
    decide,
  ) => decide(),
) {
  const keep = async (job: Promise<Affair>) => {
    const a = await job
    saved(a)
    return a
  }
  registerTrustedIpcContract(ownerDirectoryIpc.setPaused, guard, async (_e, id, reason) => {
    const result = await keep(service.setPaused(id, reason))
    if (reason !== null) await stopRuns(id).catch(() => {})
    return result
  })
  registerTrustedIpcContract(ownerDirectoryIpc.list, guard, async () => {
    await initialProfiles
    return service.list()
  })
  registerTrustedIpcContract(ownerDirectoryIpc.get, guard, (_e, id) => service.read(id))
  registerTrustedIpcContract(ownerDirectoryIpc.save, guard, (_e, a, revision) => {
    if (!revision && !a.ownerId) throw Error('新交办需要选择负责 Bot')
    return keep(service.save(a, revision))
  })
  registerTrustedIpcContract(
    ownerDirectoryIpc.pickWriteDirectory,
    guard,
    (_e, id) => pickWriteDirectory?.(id) ?? null,
  )
  registerTrustedIpcContract(ownerDirectoryIpc.confirm, guard, (_e, id, revision) =>
    keep(service.confirm(id, revision)),
  )
  registerTrustedIpcContract(
    ownerDirectoryIpc.editPlan,
    guard,
    async (_e, id, revision, stamp, edit) => {
      try {
        return await keep(service.editPlan(id, revision, stamp, edit))
      } catch (error) {
        if (!(error instanceof DeskRevisionNeedsPause)) throw error
        const paused = await keep(
          service.setPaused(id, '看板修改方案', error.expected, { revision, stamp }),
        )
        if (paused.directory?.error) throw Error(paused.directory.error)
        await stopRuns(id)
        const directory = paused.directory!
        return keep(service.editPlan(id, directory.revision, directory.planEditStamp!, edit))
      }
    },
  )
  registerTrustedIpcContract(
    ownerDirectoryIpc.decideDeskRevision,
    guard,
    (_e, id, proposal, revision, accept) =>
      serializeDecision(id, async () => {
        const before = await service.read(id)
        const result = await keep(service.decideDeskRevision(id, proposal, revision, accept))
        if (
          before.directory?.deskRevision?.source === 'board' &&
          result.confirmed &&
          !result.paused &&
          !result.directory?.error &&
          (accept || before.paused?.reason === '看板修改方案') &&
          result.research?.phase !== 'done'
        )
          resumeWork?.(id)
        return result
      }),
  )
  registerTrustedIpcContract(ownerDirectoryIpc.amend, guard, (_e, id, revision, accept?: boolean) =>
    keep(service.amend(id, revision, accept)),
  )
  registerTrustedIpcContract(ownerDirectoryIpc.upgrade, guard, (_e, id, revision) =>
    keep(service.upgrade(id, revision)),
  )
  registerTrustedIpcContract(ownerDirectoryIpc.retry, guard, (_e, id) => keep(service.retry(id)))
  registerTrustedIpcContract(ownerDirectoryIpc.assign, guard, (_e, id, ownerId, revision) =>
    keep(service.assign(id, ownerId, revision)).catch((e) => {
      if (e instanceof CrossWorkspaceReassignError) return { code: e.code, error: e.message }
      throw e
    }),
  )
  registerTrustedIpcContract(ownerDirectoryIpc.setHome, guard, async (_e, id, home) => {
    const result = await keep(service.setHome(id, home))
    if (result.paused) await stopRuns(id)
    return result
  })
  registerTrustedIpcContract(ownerDirectoryIpc.setAgentPin, guard, (_e, id, type, slot) =>
    keep(service.setAgentPin(id, type, slot)),
  )
  registerTrustedIpcContract(ownerDirectoryIpc.locateHomes, guard, () => service.locateHomes())
  registerTrustedIpcContract(ownerDirectoryIpc.preview, guard, (_e, id, name) =>
    service.preview(id, name),
  )
  registerTrustedIpcContract(ownerDirectoryIpc.reveal, guard, async (_e, id) => {
    const error = await shell.openPath(await service.location(id))
    if (error) throw Error(error)
  })
}
export function registerOwnerSources(
  guard: TrustedRendererGuard,
  sources: OwnerSourceDirectories,
  files: OwnerSourceFiles,
  ask: AskFileRead,
) {
  registerTrustedIpcContract(ownerSourceIpc.list, guard, (_e, id) => sources.list(id))
  registerTrustedIpcContract(ownerSourceIpc.prepare, guard, (_e, id, rootId) =>
    sources.prepare(id, rootId ?? undefined),
  )
  registerTrustedIpcContract(ownerSourceIpc.confirm, guard, (_e, id, token, planOnly?: boolean) =>
    sources.confirm(id, token, planOnly),
  )
  registerTrustedIpcContract(ownerSourceIpc.revoke, guard, (_e, id, grant) =>
    sources.revoke(id, grant),
  )
  registerTrustedIpcContract(ownerSourceIpc.entries, guard, (_e, id, grant, rel) =>
    sources.entries(id, grant, rel),
  )
  registerTrustedIpcContract(ownerSourceIpc.read, guard, (_e, id, grant, rel) =>
    sources.read(id, grant, rel),
  )
  registerTrustedIpcContract(ownerSourceIpc.find, guard, (_e, id, grant, terms) =>
    findSourceFiles(sources, id, grant, terms),
  )
  registerTrustedIpcContract(ownerSourceIpc.excerpt, guard, (_e, id, grant, rel, anchor) =>
    readSourceExcerpt(sources, id, grant, rel, anchor),
  )
  registerTrustedIpcContract(ownerSourceIpc.requestFile, guard, (_e, id, conversation, path) =>
    files.request(id, conversation, path, ask),
  )
  registerTrustedIpcContract(ownerSourceIpc.grantFile, guard, (_e, id, path) =>
    files.grantSkipped(id, path),
  )
  registerTrustedIpcContract(ownerSourceIpc.fileExcerpt, guard, (_e, id, grant, anchor) =>
    files.excerpt(id, grant, anchor),
  )
}
export function registerOwnerPreferences(guard: TrustedRendererGuard, prefs: OwnerPreferences) {
  registerTrustedIpcContract(ownerPreferencesIpc.get, guard, () => prefs.get())
  registerTrustedIpcContract(ownerPreferencesIpc.register, guard, (_e, purpose) =>
    prefs.register(purpose),
  )
  registerTrustedIpcContract(ownerPreferencesIpc.remove, guard, (_e, id) => prefs.remove(id))
  registerTrustedIpcContract(ownerPreferencesIpc.setDefaultParent, guard, (_e, id) =>
    prefs.setDefaultParent(id),
  )
  registerTrustedIpcContract(ownerPreferencesIpc.update, guard, (_e, change) =>
    prefs.update(change),
  )
}
