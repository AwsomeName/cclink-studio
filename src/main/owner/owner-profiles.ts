import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  MAX_DESCRIPTION_BYTES,
  type OwnerDescriptionSaveResult,
  type OwnerDescriptionSnapshot,
  ownerProfile,
  ownerProfileInput,
  ownerCreateInput,
  type OwnerCreateInput,
  type OwnerProfile,
  type OwnerProfileInput,
  type OwnerProfileList,
} from '../../shared/owner/profile'

import type { HomeLocation, WorkspaceHome } from '../../shared/owner/affair'
import { agentRoleRefsEqual, type AgentRoleRef } from '../../shared/agent-role'
import type { AffairHomes } from './affair-homes'

const legacyFile = z.object({
  version: z.literal(1),
  items: z.array(ownerProfile.partial({ workspaceHome: true })).max(200),
})
const fileSchema = z.object({ version: z.literal(1), items: z.array(ownerProfile).max(200) })
type ProfilesFile = z.infer<typeof fileSchema>
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export const PERSONAL_OWNER_FOLDER = 'Owner'
export const DESCRIPTION_FILE = '描述.md'
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function readDescription(path: string): Promise<OwnerDescriptionSnapshot> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((e) => {
    throw Error(missing(e) ? '描述文件不存在：' + path : String(e))
  })
  try {
    const st = await handle.stat()
    if (!st.isFile()) throw Error('描述文件不是普通文件')
    if (st.size > MAX_DESCRIPTION_BYTES) throw Error('描述文件过大（上限 64 KB）')
    // Bound the read even if an external editor is appending to the open file.
    const bytes = Buffer.alloc(MAX_DESCRIPTION_BYTES + 1)
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > MAX_DESCRIPTION_BYTES) throw Error('描述文件过大（上限 64 KB）')
    const data = bytes.subarray(0, size)
    return {
      content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data),
      hash: digest(data),
    }
  } finally {
    await handle.close()
  }
}

export function descriptionTemplate(p: Pick<OwnerProfile, 'name' | 'duty'>): string {
  return [
    '# ' + p.name,
    '',
    '> 这是 ' +
      p.name +
      ' 的描述文件，由你维护。Bot 只能提议修改，不能直接改；这里写的内容不授予任何权限。',
    '',
    '## 职责',
    '',
    p.duty || '（还没写）',
    '',
    '## 工作方式',
    '',
    '- 在哪里看、往哪里报：',
    '- 什么事必须先问我：',
    '',
  ].join('\n')
}

/**
 * Owner profiles (ADR 0038), the single writer of `userData/owners/profiles.json`. Each Owner also
 * gets a readable folder `我的空间/Owner/<名字>/` holding 描述.md, which belongs to the user:
 * only explicit user saves may replace it after checking the disk revision. Permissions live only in the
 * profile file, never in the readable files.
 */
export class OwnerProfileService {
  private tail: Promise<unknown> = Promise.resolve()
  constructor(
    private readonly dir: string,
    private readonly personal: () => Promise<string>,
    private readonly homes: AffairHomes,
    private readonly migrate: (ids: string[]) => Promise<Map<string, WorkspaceHome>>,
    private readonly activeWorkspace: () => { workspacePath: string | null; generation: number },
    private readonly isSelectableRole: (ref: AgentRoleRef) => boolean,
    private readonly changeRole: (
      id: string,
      commit: () => Promise<OwnerProfile>,
    ) => Promise<OwnerProfile>,
    private readonly now: () => number = Date.now,
  ) {}
  private serial<T>(fn: () => Promise<T>) {
    const job = this.tail.then(fn, fn)
    this.tail = job.catch(() => {})
    return job
  }
  private file() {
    return join(this.dir, 'profiles.json')
  }
  private async load(): Promise<ProfilesFile> {
    const handle = await open(this.file(), constants.O_RDONLY | constants.O_NOFOLLOW).catch((e) => {
      if (missing(e)) return null
      throw e
    })
    if (!handle) return { version: 1, items: [] }
    let original: string
    let data: z.infer<typeof legacyFile>
    try {
      original = await handle.readFile('utf8')
      data = legacyFile.parse(JSON.parse(original))
    } catch {
      throw Error('Bot 档案无法读取，已保留原文件：' + this.file())
    } finally {
      await handle.close()
    }
    const ids = data.items.filter((p) => !p.workspaceHome).map((p) => p.id)
    if (!ids.length) return fileSchema.parse(data)
    await this.writeFileAtomically(original, true)
    const homes = await this.migrate(ids)
    for (const p of data.items) p.workspaceHome ??= homes.get(p.id)
    const migrated = fileSchema.parse(data)
    await this.store(migrated)
    return migrated
  }
  private store(p: ProfilesFile) {
    return this.writeFileAtomically(JSON.stringify(fileSchema.parse(p)), false)
  }
  private async writeFileAtomically(body: string, backup: boolean) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const tmp = join(dirname(this.file()), '.owner-profiles-' + randomUUID() + '.tmp')
    try {
      await writeFile(tmp, body, { flag: 'wx', mode: 0o600 })
      if (backup) {
        await link(tmp, this.file() + '.bak-pre-0047').catch((e) => {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        })
      } else await rename(tmp, this.file())
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  private async root() {
    return join(await realpath(await this.personal()), PERSONAL_OWNER_FOLDER)
  }
  /** Creates `我的空间/Owner/<名字>` (or `<名字> (2)` …) and its 描述.md, never reusing a folder. */
  private async makeFolder(p: Pick<OwnerProfile, 'name' | 'duty'>) {
    const root = await this.root()
    await mkdir(root, { recursive: true })
    const st = await lstat(root)
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('“我的空间/Owner”不是普通目录')
    for (let n = 1; n <= 100; n++) {
      const folder = n === 1 ? p.name : p.name + ' (' + n + ')'
      try {
        await mkdir(join(root, folder))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw e
      }
      await writeFile(join(root, folder, DESCRIPTION_FILE), descriptionTemplate(p), { flag: 'wx' })
      return folder
    }
    throw Error('“我的空间/Owner”下同名的文件夹过多')
  }

  list(): Promise<OwnerProfileList> {
    return this.serial(async () => {
      try {
        return { items: (await this.load()).items }
      } catch (e) {
        return { items: [], error: e instanceof Error ? e.message : String(e) }
      }
    })
  }
  get(id: string): Promise<OwnerProfile | undefined> {
    return this.serial(async () => (await this.load()).items.find((p) => p.id === id))
  }
  create(input: OwnerCreateInput): Promise<OwnerProfile> {
    const active = this.activeWorkspace()
    return this.serial(async () => {
      const data = await this.load()
      const fields = ownerCreateInput.parse(input)
      this.checkRole(fields.roleRef)
      if (
        fields.workspaceHome.kind === 'local' &&
        (await realpath(fields.workspaceHome.path)) !== active.workspacePath
      )
        throw Error('只能在当前项目创建 Bot')
      fields.workspaceHome = await this.homes.normalize(fields.workspaceHome)
      if (fields.workspaceHome.kind === 'local' && !fields.workspaceHome.projectId)
        throw Error('项目编号无法核实，请重新打开项目后再创建 Bot')
      const atHome = await this.homes.locate(fields.workspaceHome)
      if (
        (active.workspacePath
          ? atHome.path !== active.workspacePath
          : fields.workspaceHome.kind !== 'personal') ||
        active.generation !== this.activeWorkspace().generation
      )
        throw Error('当前项目已变化，请在目标项目重新创建 Bot')
      if (data.items.length >= 200) throw Error('Bot 数量已达上限')
      const folder = await this.makeFolder(fields)
      const at = this.now()
      const profile = ownerProfile.parse({
        ...fields,
        id: randomUUID(),
        status: 'active',
        createdAt: at,
        updatedAt: at,
        folder,
      })
      await this.store({ version: 1, items: [...data.items, profile] })
      return profile
    })
  }
  private checkRole(ref: OwnerProfile['roleRef']) {
    if (ref && !this.isSelectableRole(ref)) throw Error('所选角色版本不可用，请重新选择类型')
  }
  /** Changes profile fields only; 描述.md stays as the user wrote it. */
  async update(id: string, input: OwnerProfileInput): Promise<OwnerProfile> {
    const fields = ownerProfileInput.parse(input)
    const before = await this.get(id)
    if (!before) throw Error('Bot 不存在')
    const changingRole = !agentRoleRefsEqual(fields.roleRef, before.roleRef)
    const commit = () =>
      this.serial(async () => {
        const data = await this.load()
        const current = data.items.find((p) => p.id === id)
        if (!current) throw Error('Bot 不存在')
        if (!agentRoleRefsEqual(current.roleRef, before.roleRef))
          throw Error('Bot 类型已变化，请重新打开编辑资料')
        if (changingRole) this.checkRole(fields.roleRef)
        const next = ownerProfile.parse({ ...current, ...fields, updatedAt: this.now() })
        await this.store({ version: 1, items: data.items.map((p) => (p.id === id ? next : p)) })
        return next
      })
    if (!changingRole) return commit()
    this.checkRole(fields.roleRef)
    // A run being drained may itself be awaiting get()/description() on the profile queue.
    return this.changeRole(id, commit)
  }
  setStatus(
    id: string,
    status: OwnerProfile['status'],
    beforeEnable?: (profile: OwnerProfile) => Promise<void>,
  ): Promise<OwnerProfile> {
    return this.serial(async () => {
      const data = await this.load()
      const current = data.items.find((p) => p.id === id)
      if (!current) throw Error('Bot 不存在')
      const next = { ...current, status, updatedAt: this.now() }
      if (status === 'active') await beforeEnable?.(next)
      await this.store({ version: 1, items: data.items.map((p) => (p.id === id ? next : p)) })
      return next
    })
  }
  async locateHomes(): Promise<Record<string, HomeLocation>> {
    const profiles = await this.serial(() => this.load())
    return Object.fromEntries(
      await Promise.all(
        profiles.items.map(async (p) => [p.id, await this.homes.locate(p.workspaceHome)] as const),
      ),
    )
  }
  async deskPath(id: string): Promise<string> {
    const profile = await this.get(id)
    if (!profile) throw Error('Bot 不存在')
    const home = profile.workspaceHome
    const location = await this.homes.locate(home)
    if (location.status === 'remote_unsupported') throw Error('远程项目暂不支持运行本地 Bot')
    if (location.status === 'missing' || !location.path) {
      const label =
        home.kind === 'personal'
          ? '我的空间'
          : (home.label ?? (home.kind === 'company' ? home.projectId : home.path))
      throw Error('Bot「' + profile.name + '」所在项目找不到：' + label)
    }
    return location.path
  }
  async location(id: string): Promise<string> {
    const p = await this.get(id)
    if (!p) throw Error('Bot 不存在')
    return join(await this.root(), p.folder)
  }
  private async descriptionPath(id: string): Promise<string> {
    const p = (await this.load()).items.find((item) => item.id === id)
    if (!p) throw Error('Bot 不存在')
    const root = await this.root()
    const folder = join(root, p.folder)
    if (
      basename(p.folder) !== p.folder ||
      p.folder === '.' ||
      p.folder === '..' ||
      !(await lstat(root)).isDirectory() ||
      !(await lstat(folder)).isDirectory()
    )
      throw Error('Bot 资料目录不是普通目录')
    return join(folder, DESCRIPTION_FILE)
  }
  descriptionSnapshot(id: string): Promise<OwnerDescriptionSnapshot> {
    return this.serial(async () => readDescription(await this.descriptionPath(id)))
  }
  async description(id: string): Promise<string> {
    return (await this.descriptionSnapshot(id)).content
  }
  saveDescription(
    id: string,
    content: string,
    expectedHash: string,
  ): Promise<OwnerDescriptionSaveResult> {
    return this.serial(async () => {
      if (Buffer.byteLength(content) > MAX_DESCRIPTION_BYTES)
        throw Error('描述文件过大（上限 64 KB）')
      const path = await this.descriptionPath(id)
      const tmp = join(dirname(path), '.description-' + randomUUID() + '.tmp')
      const bytes = Buffer.from(content)
      const stage = await open(tmp, 'wx', 0o600)
      try {
        try {
          await stage.writeFile(bytes)
        } finally {
          await stage.close()
        }
        const current = await readDescription(path)
        if (current.hash !== expectedHash) return { status: 'conflict', current }
        await rename(tmp, path)
        return { status: 'saved', hash: digest(bytes) }
      } finally {
        await unlink(tmp).catch((e) => {
          if (!missing(e)) throw e
        })
      }
    })
  }
}
