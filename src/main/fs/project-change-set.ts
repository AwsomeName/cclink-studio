import { frontendFile } from '../../shared/ipc/project-frontends'
import { readRemoteManifest } from '../project-frontends/remote-manifest'
import { realpath } from 'node:fs/promises'
import { z } from 'zod'
import type {
  ChangeInput,
  ChangeResponse,
  ChangeStatus,
  FileCheck,
} from '../../shared/ipc/project-change'
import { capabilityId } from '../../shared/custom-capability/capability-schema'
import { promotionBindingKey } from '../../shared/promotion-remote'
import { studioHomeLimit, studioHomeFile } from '../../shared/studio-home'
import { deadline, checkRelative } from '../../shared/project-remote-read'
import { boundedIdentifierSchema } from '../../shared/ipc/bounded-text-schema'
import type { CustomCapabilityService } from '../custom-capability/custom-capability-service'
import { isPromotionFile, promotionContent } from '../promotion/change-proof'
import { fileHash, type ProjectIdentity } from './project-file-source'
import type { ProjectFiles } from './project-files'
import type { RemoteProjectFiles } from './remote-project-files'
import {
  readRegularTextStrict,
  withFeatureLock,
  writeAtomicSafe,
  unlinkSafe,
} from './product-fs-guard'

export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const changeFile = z.strictObject({
  path: z.string().min(1).max(4096),
  original: digestSchema.nullable(),
  hash: digestSchema.nullable(),
  binary: z.boolean().optional(),
  generation: z.strictObject({ feature: z.string().max(255).optional() }).optional(),
})
const receipt = {
  marker: z.uuid(),
  session: boundedIdentifierSchema().optional(),
  turn: boundedIdentifierSchema().optional(),
  failure: z.string().max(2048).optional(),
}
// The old renderer did not store preconditions. Missing is distinct from
// original:null (a file that must not have existed).
const legacyFile = changeFile.omit({ original: true }).refine(isPromotionFile)
const legacy = z.strictObject({ ...receipt, proofs: z.array(legacyFile).min(1).max(4) })
const journal = z.strictObject({
  ...receipt,
  state: z.enum(['prepared', 'sent', 'unknown', 'failed', 'completed']),
  files: z
    .array(changeFile.partial({ original: true }))
    .min(1)
    .max(400),
  checks: z
    .array(
      z.strictObject({
        path: z.string().max(4096),
        result: z.enum(['verified', 'unchanged', 'mismatch', 'unknown']),
        reason: z.string().max(512).optional(),
      }),
    )
    .max(400),
  definition: z.strictObject({ id: capabilityId, hash: digestSchema.nullable() }).optional(),
  migration: digestSchema.optional(),
})
type Entry = z.infer<typeof journal>
type File = Entry['files'][number]
type Command = Awaited<ReturnType<CustomCapabilityService['prepareCommand']>>
type CapabilityActions = Pick<CustomCapabilityService, 'prepareCommand' | 'inspectCommand'>
const dir = ['project-changes']
function compare(file: File, actual: string | null): FileCheck {
  return {
    path: file.path,
    result: file.hash === actual ? 'verified' : file.original === actual ? 'unchanged' : 'mismatch',
  }
}
function unknown(file: File, e: unknown): FileCheck {
  return {
    path: file.path,
    result: 'unknown',
    reason:
      e instanceof Error && !(e instanceof z.ZodError)
        ? e.message.slice(0, 512)
        : '远程数据格式与预期不符',
  }
}
function status({ marker, state, session, turn, failure, checks }: Entry): ChangeStatus {
  return { marker, state, session, turn, failure, checks }
}

// The durable part contains only preconditions, expected hashes and receipts.
// Prompts and permission to update HTML trust expire with their activation.
export class ProjectChangeSet {
  private live = new WeakMap<ProjectIdentity, Map<string, { marker: string; command?: Command }>>()
  constructor(
    private userData: string,
    private sources: ProjectFiles,
    private owner: () => string | null,
  ) {}
  forgetCommand(project: ProjectIdentity) {
    this.live.get(project)?.delete('capability')
  }
  commandFor(project: ProjectIdentity) {
    return this.live.get(project)?.get('capability')?.command
  }
  async apply(
    { workspaceRef: ref, request }: ChangeInput,
    capabilities?: CapabilityActions,
  ): Promise<ChangeResponse> {
    const source = this.sources.open(ref)
    const project = source.project
    const owner = this.owner()
    const live = this.live.get(project) ?? new Map<string, { marker: string; command?: Command }>()
    this.live.set(project, live)
    const check = () => {
      project.assertCurrent()
      if (owner !== this.owner() || !this.sources.isActive(source)) throw Error('项目或账号已切换')
    }
    const scope =
      request.op === 'prepare'
        ? request.plan.scope
        : request.op === 'migrate'
          ? 'promotion'
          : request.scope
    const name = fileHash(JSON.stringify([owner, project.key, scope])) + '.json'
    const result = await withFeatureLock<ChangeResponse>('change:' + name, async () => {
      check()
      const root = await realpath(this.userData)
      check()
      const raw = await readRegularTextStrict(root, dir, name)
      check()
      const entry = raw === null ? undefined : journal.parse(JSON.parse(raw))
      const save = async (next: Entry) => {
        check()
        await writeAtomicSafe(root, dir, name, JSON.stringify(journal.parse(next)), check, 0o600)
        check()
        return { status: status(next) }
      }
      const end = async () => {
        check()
        await unlinkSafe(root, dir, name)
        check()
        live.delete(scope)
      }
      if (request.op === 'migrate') {
        const expected = promotionBindingKey(
          ref,
          'pending',
          owner,
          this.sources.options?.accountId(ref),
        )
        if (request.key !== expected) throw Error('旧回执与当前身份不符')
        const migration = fileHash(request.raw)
        if (entry) {
          if (entry.migration !== migration) throw Error('请先核对上一条远程指令')
          return { status: status(entry) }
        }
        const { proofs, ...old } = legacy.parse(JSON.parse(request.raw))
        if (new Set(proofs.map((f) => f.path)).size !== proofs.length)
          throw Error('旧回执含重复路径')
        return save({
          ...old,
          files: proofs,
          checks: [],
          state: old.failure ? 'failed' : 'unknown',
          migration,
        })
      }
      if (request.op === 'pending') {
        if (!entry) return {}
        if (
          live.get(scope)?.marker !== entry.marker &&
          (entry.state === 'prepared' || entry.state === 'sent')
        )
          entry.state = 'unknown'
        return { status: status(entry) }
      }
      if (request.op === 'prepare') {
        if (entry) throw Error('请先核对上一条远程指令，未重发')
        const plan = request.plan
        // All operations require a session, even on writable devices.
        const access = await source.access(deadline())
        check()
        if (!access.canUseAgent || !access.canReadText)
          throw Error('当前连接不支持远端 Agent 或文件核对')
        let command: Command | undefined
        let next: Entry
        if (plan.scope === 'capability') {
          if (!capabilities) throw Error('能力服务不可用')
          command = await capabilities.prepareCommand(ref, plan.action)
          check()
          next = {
            marker: command.marker,
            files: command.files,
            state: 'prepared',
            checks: [],
            definition: { id: command.id, hash: command.expected },
          }
        } else {
          next = { marker: plan.marker, files: plan.files, state: 'prepared', checks: [] }
        }
        if (new Set(next.files.map((f) => f.path)).size !== next.files.length)
          throw Error('文件路径重复')
        for (const f of next.files) checkRelative(f.path)
        const saved = await save(next)
        check()
        live.set(scope, { marker: next.marker, command })
        return {
          ...saved,
          command: command && { id: command.id, name: command.name, text: command.text },
        }
      }
      if (!entry || entry.marker !== request.marker) throw Error('核验已停止')
      if (request.op === 'end') {
        await end()
        return {}
      }
      const active = live.get(scope)
      if (request.op === 'report') {
        if (
          active?.marker !== entry.marker ||
          (entry.state !== 'prepared' && entry.state !== 'sent')
        )
          throw Error('回执已过期')
        if (request.state === 'completed' && entry.state !== 'sent') throw Error('尚未发送')
        entry.state = request.state
        if (request.session) entry.session = request.session
        if (request.turn) entry.turn = request.turn
        entry.failure = request.failure
        return save(entry)
      }
      if (entry.state === 'prepared' || entry.state === 'sent') entry.state = 'unknown'
      let detail: ChangeResponse['detail']
      let consistent = false
      try {
        if (scope === 'capability') {
          const definition = entry.definition
          if (!definition || !capabilities) throw Error('缺少能力核对信息')
          const prefix = '.cclink-studio/capabilities/' + definition.id + '/'
          detail = await capabilities.inspectCommand(ref, definition.id, (bytes) => {
            check()
            entry.checks = entry.files.map((f) =>
              compare(f, bytes?.digests[f.path.slice(prefix.length)] ?? null),
            )
            consistent =
              (bytes?.hash ?? null) === definition.hash &&
              entry.checks.every((c) => c.result === 'verified')
            if (!consistent) return
            // A confirmed removal invalidates the old registration even after
            // restart. Only the original foreground command may grant trust.
            if (bytes === null) return 'revoke'
            if (
              live.get(scope) === active &&
              active?.command?.marker === entry.marker &&
              active.command.expected === definition.hash &&
              active.command.id === definition.id &&
              entry.state !== 'failed'
            )
              return 'trust'
          })
          check()
        } else if (scope === 'frontend') {
          const [file] = entry.files
          if (entry.files.length !== 1 || file.path !== frontendFile || !file.hash)
            throw Error('前端清单核对路径无效')
          const actual = await readRemoteManifest(source, source.scope(deadline()))
          check()
          entry.checks = [compare(file, actual.revision)]
          consistent = entry.checks[0].result === 'verified'
        } else {
          const result = await verifyFiles(source, entry.files, scope, check)
          check()
          entry.checks = result.checks
          consistent = result.consistent
        }
      } catch (e) {
        check()
        consistent = false
        entry.checks = entry.files.map((f) => unknown(f, e))
      }
      if (!consistent || (entry.state === 'failed' && scope !== 'home')) return save(entry)
      await end()
      check()
      return { status: { ...status(entry), state: 'verified' }, detail }
    })
    check()
    return result
  }
}

async function verifyFiles(
  source: RemoteProjectFiles,
  files: File[],
  scope: 'home' | 'promotion',
  check: () => void,
) {
  const signal = deadline()
  const access = await source.access(signal)
  check()
  if (!access.canReadText) throw Error(access.reason || '当前连接不支持回读')
  const read = async (group: File[]) => {
    const present = []
    const absent = []
    for (const f of group) {
      checkRelative(f.path)
      if (scope === 'home' ? f.path !== studioHomeFile : !isPromotionFile(f))
        throw Error('核对路径无效')
      if (f.binary && !access.canReadBinary) throw Error('当前连接不支持二进制核对')
      if (f.hash === null) {
        const meta = await source.stat(f.path, signal)
        check()
        if (!meta) {
          absent.push(f)
          continue
        }
      }
      present.push({
        path: f.path,
        maxBytes:
          scope === 'home'
            ? studioHomeLimit
            : f.binary || !f.hash
              ? 64 * 1024 * 1024
              : 2 * 1024 * 1024,
      })
    }
    const bytes = await source.readGroup(present, 72 * 1024 * 1024, signal)
    check()
    for (const f of absent) {
      const meta = await source.stat(f.path, signal)
      check()
      if (meta) throw Error('文件已变化')
    }
    return group.map((f) => {
      const data = bytes.get(f.path)
      if (!data) return compare(f, null)
      try {
        const content =
          scope === 'home'
            ? new TextDecoder('utf-8', { fatal: true }).decode(data)
            : promotionContent(f, data)
        const hash = fileHash(content)
        return compare(f, hash !== f.hash && fileHash(data) === f.original ? f.original : hash)
      } catch (e) {
        return unknown(f, e)
      }
    })
  }
  try {
    const checks = await read(files)
    check()
    return { checks, consistent: checks.every((c) => c.result === 'verified') }
  } catch (error) {
    check()
    // Individual diagnostics cannot prove a coherent group.
    const checks: FileCheck[] = []
    for (const f of files) {
      if (files.length === 1) {
        checks.push(unknown(f, error))
        break
      }
      try {
        const [item] = await read([f])
        check()
        checks.push(item)
      } catch (e) {
        check()
        checks.push(unknown(f, e))
      }
    }
    return { checks, consistent: false }
  }
}
