import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  ownerProfile,
  ownerProfileInput,
  type OwnerProfile,
  type OwnerProfileInput,
  type OwnerProfileList,
} from '../../shared/owner/profile'

const fileSchema = z.object({ version: z.literal(1), items: z.array(ownerProfile).max(200) })
type ProfilesFile = z.infer<typeof fileSchema>
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export const PERSONAL_OWNER_FOLDER = 'Owner'
export const DESCRIPTION_FILE = '描述.md'
const MAX_DESCRIPTION_BYTES = 64 * 1024

export function descriptionTemplate(p: Pick<OwnerProfile, 'name' | 'duty'>): string {
  return [
    '# ' + p.name,
    '',
    '> 这是 ' +
      p.name +
      ' 的描述文件，由你维护。Owner 只能提议修改，不能直接改；这里写的内容不授予任何权限。',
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
 * it is written once from the template and never overwritten here. Permissions live only in the
 * profile file, never in the readable files.
 */
export class OwnerProfileService {
  private tail: Promise<unknown> = Promise.resolve()
  constructor(
    private readonly dir: string,
    private readonly personal: () => Promise<string>,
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
    try {
      const handle = await open(this.file(), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        return fileSchema.parse(JSON.parse(await handle.readFile('utf8')))
      } finally {
        await handle.close()
      }
    } catch (e) {
      if (missing(e)) return { version: 1, items: [] }
      throw Error('Owner 档案无法读取，已保留原文件：' + this.file())
    }
  }
  private async store(p: ProfilesFile) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const tmp = join(dirname(this.file()), '.owner-profiles-' + randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify(fileSchema.parse(p)), { flag: 'wx', mode: 0o600 })
    try {
      await rename(tmp, this.file())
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
    throw Error('同名的 Owner 目录过多')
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
  create(input: OwnerProfileInput): Promise<OwnerProfile> {
    return this.serial(async () => {
      const data = await this.load()
      const fields = ownerProfileInput.parse(input)
      if (data.items.length >= 200) throw Error('Owner 数量已达上限')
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
  /** Changes profile fields only; 描述.md stays as the user wrote it. */
  update(id: string, input: OwnerProfileInput): Promise<OwnerProfile> {
    return this.serial(async () => {
      const data = await this.load()
      const current = data.items.find((p) => p.id === id)
      if (!current) throw Error('Owner 不存在')
      const next = ownerProfile.parse({
        ...current,
        ...ownerProfileInput.parse(input),
        updatedAt: this.now(),
      })
      await this.store({ version: 1, items: data.items.map((p) => (p.id === id ? next : p)) })
      return next
    })
  }
  setStatus(id: string, status: OwnerProfile['status']): Promise<OwnerProfile> {
    return this.serial(async () => {
      const data = await this.load()
      const current = data.items.find((p) => p.id === id)
      if (!current) throw Error('Owner 不存在')
      const next = { ...current, status, updatedAt: this.now() }
      await this.store({ version: 1, items: data.items.map((p) => (p.id === id ? next : p)) })
      return next
    })
  }
  async location(id: string): Promise<string> {
    const p = await this.get(id)
    if (!p) throw Error('Owner 不存在')
    return join(await this.root(), p.folder)
  }
  async description(id: string): Promise<string> {
    const path = join(await this.location(id), DESCRIPTION_FILE)
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch((e) => {
      throw Error(missing(e) ? '描述文件不存在：' + path : String(e))
    })
    try {
      const st = await handle.stat()
      if (!st.isFile()) throw Error('描述文件不是普通文件')
      if (st.size > MAX_DESCRIPTION_BYTES) throw Error('描述文件过大（上限 64 KB）')
      return await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
  }
}
