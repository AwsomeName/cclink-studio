import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import {
  library,
  folderImpact,
  folderImpactConflict,
  knowledgeSummary,
  memoryDraft,
  type Library,
  type MemoryRequest,
  type Draft,
  type Note,
  projectMemory,
  needsGithubVerification,
  githubVerified,
  projectionLimit,
  sameRepository,
  remaining,
  address,
} from '../../shared/personal-memory'
import { memoryRejection } from './memory-rejection'

export class MemoryError extends Error {}
export class MemoryConflict extends MemoryError {}
export class MemoryUnavailable extends MemoryError {}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new MemoryError(message)
}
export function validate(text: string) {
  const rejection = memoryRejection(text)
  check(
    !rejection &&
      !/(?:password|密码|令牌|api[_ -]?key|token)\s*[:：=]\s*\S+|(?:当前任务|交办)进度\s*[:：]/i.test(
        text,
      ),
    rejection ?? '不要保存凭证、授权或实时任务进度',
  )
}
function fresh(): Library {
  return library.parse({
    format: 1,
    installation: randomUUID(),
    revision: 1,
    entries: [],
    uses: [],
    folders: [
      { name: '未分类', id: randomUUID(), github: false, cloudflare: false, search: false },
    ],
    github: { copies: [], pending: [] },
    cloudflare: { copies: [], pending: [] },
  })
}
export class MemoryStore {
  private data?: Library
  private stamp?: string
  private writing?: Library
  private queue = Promise.resolve()
  constructor(private file: string) {}
  private async fingerprint(file: string) {
    const info = await stat(file, { bigint: true })
    return [info.ino, info.size, info.mtimeNs, info.mode].join('/')
  }
  private async load() {
    try {
      const stamp = await this.fingerprint(this.file)
      if (this.data && this.stamp === stamp) return this.data
      const data = library.parse(JSON.parse(await readFile(this.file, 'utf8')))
      // Never infer a stable account, repository ID or branch ownership from old names.
      const state = data.github
      if (state.destination) {
        state.origin ??= data.githubRepository ? 'independent' : 'diary'
        if (!state.identity)
          state.error = '历史绑定缺少账号与仓库身份，请重新核对并绑定。原分支请在 GitHub 手动核实。'
      }
      reconcileCleanup(data)
      this.stamp = stamp
      this.data = data
    } catch (e) {
      if (this.data || (e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new MemoryUnavailable('读取个人记忆失败，已停止写入。请检查本机文件。')
      await this.persist(fresh())
    }
    return this.data!
  }
  private async persist(next: Library, beforeReplace?: () => void) {
    const tmp = this.file + '.' + randomUUID()
    try {
      const data = library.parse(next)
      const json = JSON.stringify(data)
      check(Buffer.byteLength(json) < 16 * 1024 * 1024, '个人记忆已达本机容量上限')
      await writeFile(tmp, json, { flag: 'wx', mode: 0o600 })
      const stamp = await this.fingerprint(tmp)
      if (this.stamp && this.stamp !== (await this.fingerprint(this.file)))
        throw new MemoryConflict('记忆已变化，请重新核对后保存')
      beforeReplace?.()
      await rename(tmp, this.file)
      this.stamp = stamp
      this.data = data
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  async read(options?: { lastCommitted?: boolean }) {
    const job = this.queue.then(async () =>
      structuredClone(options?.lastCommitted && this.data ? this.data : await this.load()),
    )
    this.queue = job.then(
      () => {},
      () => {},
    )
    return job
  }
  changed(revision: number, unchanged?: (snapshot: Library) => boolean) {
    // Check both sides of the atomic replacement. Independent readers may revalidate
    // their exact selection instead of being canceled by an unrelated repository edit.
    const changed = (state: Library) => state.revision !== revision && !unchanged?.(state)
    return !this.data || changed(this.data) || (!!this.writing && changed(this.writing))
  }
  update<T>(edit: (data: Library) => T, beforeReplace?: () => void) {
    const job = this.queue.then(async () => {
      const data = structuredClone(await this.load())
      const result = edit(data)
      this.writing = data
      try {
        await this.persist(data, beforeReplace)
      } finally {
        this.writing = undefined
      }
      return result
    })
    this.queue = job.then(
      () => {},
      () => {},
    )
    return job
  }
}
export function saveNote(data: Library, draft: Draft, source: string, id?: string) {
  draft = memoryDraft.parse(draft)
  const prior = data.entries.find((e) => e.id === id)
  check(!id || prior, '条目已删除')
  const folder = data.folders.find((f) => f.id === draft.folder)
  check(folder, '文件夹不存在')
  check(!draft.inject || (folder.search && draft.enabled), '请先启用条目并允许文件夹搜索')
  validate(draft.title + '\n' + draft.text)
  if (!prior) validate(source)
  if (prior && (Object.keys(draft) as (keyof Draft)[]).every((k) => draft[k] === prior[k])) return
  const now = Date.now()
  const note: Note = {
    ...draft,
    id: prior?.id ?? randomUUID(),
    version: (prior?.version ?? 0) + 1,
    contentVersion:
      prior && prior.text === draft.text && prior.title === draft.title
        ? (prior.contentVersion ?? prior.version)
        : (prior?.version ?? 0) + 1,
    source: prior?.source ?? source,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
  }
  if (
    prior &&
    (['enabled', 'folder', 'workspace', 'agent'] as const).some((k) => prior[k] !== note[k])
  )
    note.accessVersion = note.version
  if (prior) Object.assign(prior, note)
  else data.entries.unshift(note)
}
// Only a previously persisted destination can represent the old shared binding.
export function boundRepository(data: Library) {
  return data.githubRepository ?? data.github.destination
}
export function reconcileCleanup(data: Library) {
  const state = data.github
  for (const item of data.pendingCleanup ?? []) {
    if (item.manual) continue
    const migration = item.migration
    if (!item.identity || (item.waitingFor && !migration)) {
      item.manual = true
      item.error = '旧清理记录缺少身份或核实范围。已保留原分支，请在 GitHub 自行核对。'
      delete item.waitingFor
      continue
    }
    if (!migration) continue
    const selected = new Set(data.folders.filter((f) => f.github).map((f) => f.id))
    const desired = new Map(projectMemory(data, 'github').map((e) => [e.id, e.version]))
    if (
      !sameRepository(migration.repository, state.destination) ||
      migration.identity.repositoryId !== state.identity?.repositoryId ||
      migration.identity.accountId !== state.identity?.accountId ||
      !migration.folders.every((id) => selected.has(id)) ||
      !migration.entries.every((e) => (desired.get(e.id) ?? 0) >= e.version)
    ) {
      item.manual = true
      item.error = '原迁移已中止或范围缩小。原分支已保留，请在 GitHub 核对后自行处理。'
      delete item.waitingFor
    } else if (githubVerified(data)) {
      delete item.waitingFor
      migration.head = state.head
      migration.absentAt = state.absentAt
    } else item.waitingFor = migration.repository
  }
}
export function editLibrary(data: Library, input: MemoryRequest, source?: string) {
  check('revision' in input && input.revision === data.revision, '记忆已变化，请重新核对后保存')
  if (input.op === 'folder') {
    const f = input.folder
    if (input.impact) {
      const actual = folderImpact({ ...data, ...knowledgeSummary(data) }, f.id)
      check(isDeepStrictEqual(actual, input.impact), folderImpactConflict)
    }
    const prior = data.folders.find((p) => p.id === f.id)
    if (!f.search && prior?.knowledge) f.knowledge = false
    if (f.knowledge && !prior?.knowledge) {
      const k = data.knowledge
      check(
        f.search && k.ready && k.account === input.account && k.instance === input.instance,
        '请先允许搜索并核对知识库账号与实例',
      )
    }
    validate(f.name)
    check(!data.folders.some((p) => p.name === f.name && p.id !== f.id), '文件夹名称重复')
    if (prior === data.folders[0]) check(f.name === prior.name, '未分类不能改名')
    for (const target of ['github', 'cloudflare'] as const) {
      if (!f[target] || prior?.[target]) continue
      const dest =
        target === 'github'
          ? boundRepository(data)
          : data.deploy?.step === 5
            ? address(data.deploy)
            : undefined
      check(dest && dest === input[target], '请先配置并核对同步目标')
      const state = data[target]
      if (state.destination !== dest) {
        check(
          !state.copies.length && !state.pending.length && !data.folders.some((p) => p[target]),
          '请先撤回原目标的副本',
        )
        data[target] = { destination: dest, copies: [], pending: [], attempts: [] }
      }
    }
    for (const e of data.entries.filter((e) => e.folder === f.id)) {
      if (!f.search) e.inject = false
      if (prior && prior.name !== f.name) {
        for (const target of ['github', 'cloudflare'] as const) {
          const copy = data[target].copies.find((c) => c.id === e.id)
          if (copy) copy.folder ??= prior.name
        }
      }
      if (prior?.search !== f.search) {
        e.accessVersion = ++e.version
        e.updatedAt = Date.now()
      }
    }
    if (prior) Object.assign(prior, f)
    else data.folders.push(f)
  } else if (input.op === 'removeFolder') {
    check(data.folders[0].id !== input.id, '未分类不能删除')
    data.folders = data.folders.filter((f) => f.id !== input.id)
    for (const e of data.entries.filter((e) => e.folder === input.id)) {
      e.folder = data.folders[0].id
      e.inject = false
      e.updatedAt = Date.now()
      e.accessVersion = ++e.version
    }
  } else if (input.op === 'remove') {
    data.entries = data.entries.filter((e) => e.id !== input.id)
    data.uses = data.uses.filter((e) => e.id !== input.id)
  } else if (input.op === 'save')
    saveNote(data, input.draft, source ?? (input.file ? '导入 · ' + input.file : '手写'), input.id)
  else if (input.op === 'decide' && input.draft && source) saveNote(data, input.draft, source)
  else throw new MemoryError('操作无效')
  data.revision++
  reconcileCleanup(data)
  for (const t of ['github', 'cloudflare'] as const) {
    const diff = remaining(data, t)
    if (
      !diff.send.length &&
      !diff.remove.length &&
      !(t === 'github' && needsGithubVerification(data))
    )
      data[t].error = undefined
  }
}
export function projection(data: Library, target: 'github' | 'cloudflare') {
  const desired = projectMemory(data, target)
  const state = data[target]
  const { remove } = remaining(data, target)
  // Prioritize withdrawal. Never send a newly added record as part of a removal.
  const prior = new Set(state.copies.map((e) => e.id))
  const rows = remove.length ? desired.filter((e) => prior.has(e.id)) : desired
  const body = JSON.stringify(rows)
  if (Buffer.byteLength(body) > projectionLimit) {
    if (remove.length) return { rows: [], body: '[]' }
    throw new MemoryError('单个目标超过 1.5 MB，请减少勾选范围')
  }
  return { rows, body }
}
