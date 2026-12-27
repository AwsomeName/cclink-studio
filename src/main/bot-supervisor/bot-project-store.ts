import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { isSeq, parseDocument } from 'yaml'
import { z } from 'zod'
import {
  BotFileError,
  canTransitionBotStatus,
  parseBotSupervisionFile,
  serializeBotSupervisionFile,
} from '../../shared/bot-supervisor/bot-supervision-file'
import {
  botId,
  type BotManagedSession,
  botSlotsSchema,
  type BotSlots,
  type BotIssue,
  managedSessionSchema,
  workerId,
  type BotSupervisionDocument,
  type BotTaskSnapshot,
} from '../../shared/bot-supervisor/bot-supervisor-types'
import {
  containsBriefSecretText,
  containsObviousSecretText,
} from '../git/cclink-studio-path-policy'

const stateSchema = z.strictObject({
  enabled: z.boolean(),
  projectId: z.string().min(1),
  rootPath: z.string().min(1),
  directoryIdentity: z.strictObject({ dev: z.string(), ino: z.string() }),
  slots: botSlotsSchema.optional(),
  baselines: z
    .record(
      botId,
      z.strictObject({
        conflictStep: botId.optional(),
        head: z.string().regex(/^[a-f0-9]{40,64}$/),
        base: z.string().regex(/^[a-f0-9]{40,64}$/),
      }),
    )
    .optional(),
  confirmedTaskDigests: z.record(botId, z.string().regex(/^[a-f0-9]{64}$/)),
})
const filename = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^/\\\0\r\n]+\.bot\.md$/)
const sessionsSchema = z.record(
  workerId,
  managedSessionSchema.extend({
    scope: z.literal('project'),
    slot: botSlotsSchema.shape.worker.optional(),
    file: filename,
    baseHead: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
    base: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
    reviewedLedger: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    reviewedExitCodes: z.array(z.number().int()).optional(),
    reviewedRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
)
type State = z.infer<typeof stateSchema>
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
class ConfirmationRequired extends BotFileError {
  constructor(
    file: string,
    line: number,
    readonly hash: string,
    readonly preview: BotSupervisionDocument,
  ) {
    super('PRIVILEGE_ESCALATION_BLOCKED', '门禁命令或写入范围需重新确认', line, file)
  }
}

const limit = 2 * 1024 * 1024
function unsafe(path: string): never {
  throw new BotFileError('UNSAFE_PATH', '拒绝不安全的目录或文件', undefined, basename(path))
}
function directory(path: string, create = false, privateDir = false) {
  let info = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  if (!info && create) {
    mkdirSync(path, { mode: 0o700 })
    info = lstatSync(path, { bigint: true })
  }
  if (!info) return
  if (!info.isDirectory() || realpathSync(path) !== path) unsafe(path)
  if (privateDir && (info.mode & 0o777n) !== 0o700n) chmodSync(path, 0o700)
  return { dev: String(info.dev), ino: String(info.ino) }
}
function read(path: string): string | undefined {
  if (!directory(dirname(path))) return
  const before = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  if (!before) return
  if (!before.isFile() || before.nlink !== 1n || before.size > limit) unsafe(path)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd, { bigint: true })
    if (
      !stat.isFile() ||
      stat.size > limit ||
      stat.dev !== before.dev ||
      stat.ino !== before.ino ||
      realpathSync(path) !== path
    )
      unsafe(path)
    const bytes = readFileSync(fd)
    if (
      bytes.byteLength > limit ||
      bytes.includes(0) ||
      !Buffer.from(bytes.toString()).equals(bytes)
    )
      unsafe(path)
    return bytes.toString()
  } finally {
    closeSync(fd)
  }
}
function atomic(path: string, content: string, expected: string | undefined) {
  const parent = dirname(path)
  if (!directory(parent) || Buffer.byteLength(content) > limit) unsafe(path)
  const tmp = join(parent, '.bot-' + randomUUID() + '.tmp')
  writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 })
  try {
    if (read(path) !== expected)
      throw new BotFileError('STALE_REVISION', '文件已变更，请重新读取', undefined, basename(path))
    renameSync(tmp, path)
  } catch (error) {
    unlinkSync(tmp)
    throw error
  }
}
function scan(file: string, source: string) {
  const lines = source.split(/\r?\n/)
  const suspect = (value: string) =>
    containsBriefSecretText(value) || containsObviousSecretText(value)
  if (!suspect(source)) return
  let index = lines.findIndex(suspect)
  if (index < 0) index = lines.findIndex((line, i) => suspect(line + '\n' + (lines[i + 1] ?? '')))
  throw new BotFileError(
    'SECRET_DETECTED_IN_DECLARATIVE_FILE',
    '疑似包含凭证，已拒绝加载',
    Math.max(1, index + 1),
    file,
  )
}
function decode<T>(raw: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(raw))
  } catch {
    throw new BotFileError('INVALID_STATE', '项目 Bot 本机状态损坏')
  }
}
function authority(file: string, task: BotSupervisionDocument) {
  const writes = task.steps
    .filter((step) => step.mode !== 'readonly' && step.mode !== 'research')
    .map(({ id, kind, mode, target }) => ({ id, kind, mode, target }))
  return {
    hash: digest(JSON.stringify([file, task.id, task.verify_commands, writes])),
    needsConfirmation: !!(task.verify_commands.length || writes.length),
  }
}

/** Construct only for a host-resolved local project. No watcher, model or filesystem writes on open. */
export class BotProjectStateStore {
  private readonly root: string
  private readonly data: string
  private readonly initial: State
  private readonly controls: string[]
  constructor(userData: string, projectId: string, rootPath: string) {
    if (!projectId || !isAbsolute(rootPath) || !isAbsolute(userData)) unsafe(rootPath)
    const canonical = (path: string) =>
      join(realpathSync(dirname(resolve(path))), basename(resolve(path)))
    this.root = canonical(rootPath)
    const identity = directory(this.root)
    if (!identity) unsafe(this.root)
    const home = canonical(userData)
    this.controls = [
      home,
      join(home, 'bot'),
      join(home, 'bot', 'projects'),
      join(home, 'bot', 'projects', digest(projectId)),
    ]
    this.data = this.controls[3]
    this.initial = {
      enabled: false,
      projectId,
      rootPath: this.root,
      directoryIdentity: identity,
      confirmedTaskDigests: {},
    }
  }
  private checkRoot(state: State) {
    const identity = directory(this.root)
    if (
      !identity ||
      state.projectId !== this.initial.projectId ||
      state.rootPath !== this.root ||
      identity.dev !== state.directoryIdentity.dev ||
      identity.ino !== state.directoryIdentity.ino
    )
      throw new BotFileError('PROJECT_IDENTITY_MISMATCH', '项目目录身份已变更')
  }
  private load() {
    this.checkRoot(this.initial)
    const path = join(this.data, 'state.json')
    const raw = this.controls.every((dir) => directory(dir)) ? read(path) : undefined
    const state = raw === undefined ? structuredClone(this.initial) : decode(raw, stateSchema)
    this.checkRoot(state)
    return { path, raw, state }
  }
  getState() {
    return this.load().state
  }
  private enabled() {
    const result = this.load()
    if (!result.state.enabled) throw new BotFileError('NOT_ENABLED', '项目 Bot 未开启')
    return result
  }
  setEnabled(enabled: boolean) {
    const { path, raw, state } = this.load()
    if (!enabled && !state.enabled) return
    if (!enabled) {
      const sessions = this.sessions()
      for (const entry of Object.values(sessions.entries)) entry.generation++
      atomic(sessions.path, JSON.stringify(sessions.entries), sessions.raw)
    }
    if (enabled) {
      this.controls.forEach((dir, i) => directory(dir, true, i > 0))
      for (const sub of ['', '记忆', '记忆/经验卡', '记忆/复盘日志', '督导事务'])
        directory(join(this.root, 'Bot', sub), true)
      for (const file of ['SOUL.md', '记忆/工作规则.md']) {
        const target = join(this.root, 'Bot', file)
        const old = read(target)
        if (old === undefined) atomic(target, '# ' + basename(file, '.md') + '\n', undefined)
        else scan(file, old)
      }
      const sessions = join(this.data, 'sessions.json')
      if (read(sessions) === undefined) atomic(sessions, '{}', undefined)
    }
    atomic(path, JSON.stringify({ ...state, enabled }), raw)
  }
  excludeFromGit() {
    this.enabled()
    const git = join(this.root, '.git')
    if (!directory(git)) unsafe(git)
    directory(join(git, 'info'), true)
    const path = join(git, 'info', 'exclude')
    const old = read(path)
    if (old?.split(/\r?\n/).some((line) => /^\/?Bot\/$/.test(line))) return false
    const eol = old?.includes('\r\n') ? '\r\n' : '\n'
    atomic(path, (old ?? '') + (old && !old.endsWith('\n') ? eol : '') + '/Bot/' + eol, old)
    return true
  }
  readMarkdown(file: string) {
    this.enabled()
    if (!/^(?:SOUL|记忆\/工作规则|记忆\/(?:经验卡|复盘日志)\/[^/\\\0\r\n]+)\.md$/.test(file))
      unsafe(file)
    const path = join(this.root, 'Bot', file)
    const raw = read(path)
    if (raw === undefined) unsafe(path)
    scan(file, raw)
    return raw
  }
  private readLedger(file: string) {
    if (!filename.safeParse(file).success) unsafe(file)
    const target = join(this.root, 'Bot', '督导事务', file)
    const source = read(target)
    if (source === undefined) unsafe(file)
    scan(file, source)
    const parsed = parseBotSupervisionFile(source)
    if (parsed.readOnly)
      throw new BotFileError(parsed.error.code, parsed.error.message, parsed.error.line, file)
    const task = parsed.document
    // YAML can encode credential characters via escape sequences.
    for (const command of task.verify_commands) scan(file, command)
    if (task.scope !== 'project')
      throw new BotFileError(
        'PRIVILEGE_ESCALATION_BLOCKED',
        '项目账本不能变更作用域',
        source.slice(0, source.indexOf('scope:')).split('\n').length,
        file,
      )
    return { task, target, source }
  }
  private task(file: string, confirmHash?: string) {
    const { state, path, raw } = this.enabled()
    const ledger = this.readLedger(file)
    const { task, source } = ledger
    const auth = authority(file, task)
    const confirmed = Object.hasOwn(state.confirmedTaskDigests, task.id)
      ? state.confirmedTaskDigests[task.id]
      : undefined
    if (confirmHash !== undefined) {
      if (digest(source) !== confirmHash)
        throw new BotFileError('STALE_REVISION', '请重新确认当前文件', undefined, file)
      state.confirmedTaskDigests[task.id] = auth.hash
      atomic(path, JSON.stringify(state), raw)
    } else if ((auth.needsConfirmation || confirmed) && confirmed !== auth.hash) {
      const line = source
        .split(/\r?\n/)
        .findIndex((line) => /^(?:verify_commands:|- \[.\] )/.test(line))
      throw new ConfirmationRequired(file, line < 0 ? 2 : line + 1, digest(source), task)
    }
    return ledger
  }
  confirmTask(file: string, expectedHash: string) {
    this.task(file, expectedHash)
  }
  readTask(file: string): BotTaskSnapshot {
    try {
      const { task, source } = this.task(file)
      return { file, hash: digest(source), readOnly: false, document: task }
    } catch (error) {
      if (!(error instanceof BotFileError)) throw error
      const { code, message, line } = error
      return {
        file,
        hash: error instanceof ConfirmationRequired ? error.hash : '',
        ...(error instanceof ConfirmationRequired
          ? { preview: error.preview, taskId: error.preview.id }
          : {}),
        readOnly: true,
        error: { file, code, message, line },
      }
    }
  }
  listTasks() {
    if (!this.getState().enabled) return []
    const dir = join(this.root, 'Bot', '督导事务')
    if (!directory(dir)) unsafe(dir)
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.bot.md'))
      .sort()
    const ids = new Map<string, string[]>()
    const tasks = files.map((file) => {
      const snapshot = this.readTask(file)
      const id = snapshot.readOnly ? snapshot.taskId : snapshot.document.id
      if (id) ids.set(id, [...(ids.get(id) ?? []), file])
      return snapshot
    })
    const conflicts = new Set([...ids.values()].filter((group) => group.length > 1).flat())
    return tasks.map(
      (item): BotTaskSnapshot =>
        conflicts.has(item.file)
          ? {
              file: item.file,
              hash: '',
              readOnly: true,
              error: {
                code: 'TASK_IDENTITY_MISMATCH',
                message: '重复的事务编号',
                file: item.file,
                line: 2,
              },
            }
          : item,
    )
  }
  findTask(id: string, hash?: string) {
    for (const item of this.listTasks()) {
      if (!item.hash) continue
      const task = item.readOnly ? item.preview : item.document
      if (!task || task.id !== id) continue
      if (hash !== undefined && hash !== item.hash)
        throw new BotFileError('STALE_REVISION', '事务已变化')
      return { file: item.file, task }
    }
    throw new BotFileError('TASK_IDENTITY_MISMATCH', '事务缺失、损坏或身份冲突')
  }
  saveSource(id: string, hash: string, next: string) {
    const { file, task } = this.findTask(id, hash)
    if (['running', 'waiting_review', 'done', 'dropped'].includes(task.status))
      throw Error('请先暂停督导，已结束的事务不可修改')
    scan(file, next)
    const result = parseBotSupervisionFile(next)
    if (result.readOnly) throw Error('第 ' + result.error.line + ' 行 · ' + result.error.message)
    const doc = result.document
    if (doc.id !== id || doc.scope !== 'project' || doc.status !== task.status)
      throw Error('不能直接更改事务编号、作用域或状态')
    for (const command of doc.verify_commands) scan(file, command)
    const { target, source } = this.readLedger(file)
    if (digest(source) !== hash) throw Error('账本已变化，请刷新后重新编辑')
    atomic(target, next, source)
  }
  createTask(goal: string, commands: string[]) {
    this.enabled()
    const id = randomUUID()
    const file = id + '.bot.md'
    const source = [
      '---',
      'cclink: bot-supervision/1',
      'id: ' + id,
      'scope: project',
      'status: draft',
      'verify_commands: ' + JSON.stringify(commands),
      'updated: ' + new Date().toISOString(),
      '---',
      '## 目标与约束',
      goal,
      '<!-- bot:steps -->',
      '<!-- /bot:steps -->',
      '<!-- bot:log -->',
      '<!-- /bot:log -->',
      '',
    ].join('\n')
    scan(file, source)
    if (parseBotSupervisionFile(source).readOnly)
      throw new BotFileError('INVALID_LEDGER', '目标或门禁命令无效')
    atomic(join(this.root, 'Bot', '督导事务', file), source, undefined)
    return id
  }
  current(file: string, expected: BotSupervisionDocument) {
    const ledger = this.task(file)
    if (ledger.source !== expected.source)
      throw new BotFileError('STALE_REVISION', '督导事务已被修改，请重新确认')
    return ledger
  }
  update(
    file: string,
    expected: BotSupervisionDocument,
    patch: Parameters<typeof serializeBotSupervisionFile>[1],
    message: string,
  ) {
    const { task, source, target } = this.current(file, expected)
    const now = new Date().toISOString()
    const next = serializeBotSupervisionFile(task, {
      ...patch,
      updated: now,
      log: [...task.log, '- ' + now + ' ' + message.replace(/[\r\n]+/g, ' ').slice(0, 1600)],
    })
    scan(file, next)
    const parsed = parseBotSupervisionFile(next)
    if (parsed.readOnly) throw new BotFileError('INVALID_LEDGER', '更新后的账本无效')
    atomic(target, next, source)
    // A subsequent edit must never become part of a host-issued target confirmation.
    return parsed.document
  }
  // Only a main-created target can replace a placeholder without another authority prompt.
  bindTarget(file: string, task: BotSupervisionDocument, stepId: string, target: string) {
    const next = this.update(
      file,
      task,
      { steps: task.steps.map((s) => (s.id === stepId ? { ...s, target } : s)) },
      '[' + stepId + '] ' + (target ? '已关联 ' + target : '本人确认重建已丢失的隔离目录'),
    )
    if (authority(file, next).hash !== authority(file, task).hash)
      this.confirmTask(file, digest(next.source))
    return next
  }
  setSlots(slots: BotSlots) {
    const { state, path, raw } = this.enabled()
    atomic(path, JSON.stringify({ ...state, slots: botSlotsSchema.parse(slots) }), raw)
  }
  setBaseline(id: string, baseline?: { head: string; base: string; conflictStep?: string }) {
    const { state, path, raw } = this.enabled()
    const baselines = { ...state.baselines, [id]: baseline }
    atomic(path, JSON.stringify({ ...state, baselines }), raw)
  }
  treeMissing(entry: string | BotManagedSession) {
    const s = typeof entry === 'string' ? this.sessions().entries[entry] : entry
    return (
      s?.mode === 'worktree' &&
      !!s.worktreePath &&
      !lstatSync(s.worktreePath, { throwIfNoEntry: false })
    )
  }
  memoryIssues() {
    const issues: BotIssue[] = []
    const inspect = (file: string, load: () => unknown) => {
      try {
        load()
      } catch (error) {
        if (!(error instanceof BotFileError)) throw error
        issues.push({ file, line: error.line, code: error.code, message: error.message })
      }
    }
    for (const file of ['SOUL.md', '记忆/工作规则.md']) inspect(file, () => this.readMarkdown(file))
    inspect('记忆/经验卡', () => {
      const dir = join(this.root, 'Bot', '记忆/经验卡')
      if (!directory(dir)) unsafe(dir)
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith('.md')) continue
        const file = '记忆/经验卡/' + name
        inspect(file, () => this.readMarkdown(file))
      }
    })
    return issues
  }
  memory(tags: string) {
    const soul = this.readMarkdown('SOUL.md').slice(0, 800)
    const rules = this.readMarkdown('记忆/工作规则.md').slice(0, 1000)
    const cards: string[] = []
    const dir = join(this.root, 'Bot', '记忆/经验卡')
    if (!directory(dir)) unsafe(dir)
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.md')) continue
      const card = this.readMarkdown('记忆/经验卡/' + name)
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(card)
      if (!header) continue
      const doc = parseDocument(header[1])
      const tagsNode = doc.get('tags', true)
      if (!isSeq(tagsNode)) continue
      const keys = z.array(z.string().min(1)).safeParse(tagsNode.toJSON())
      if (!doc.errors.length && keys.success && keys.data.some((tag) => tags.includes(tag)))
        cards.push(card)
      if (cards.length === 2) break
    }
    return { soul, rules, cards }
  }
  recap(task: BotSupervisionDocument, reason: string) {
    this.enabled()
    const file = '记忆/复盘日志/' + task.updated.slice(0, 7) + '.md'
    const path = join(this.root, 'Bot', file)
    const old = read(path)
    const next =
      (old ?? '') +
      '- ' +
      task.updated +
      ' ' +
      task.id +
      '\n  结果 ' +
      reason +
      '\n  已完成 ' +
      task.steps.filter((s) => s.done).length +
      '/' +
      task.steps.length +
      '\n'
    scan(file, next)
    atomic(path, next, old)
  }
  managed(taskId?: string) {
    return Object.entries(this.sessions().entries).filter(([, s]) => !taskId || s.taskId === taskId)
  }
  fence(taskId: string, paused: boolean) {
    const { path, raw, entries } = this.sessions()
    for (const session of Object.values(entries)) {
      if (session.taskId !== taskId) continue
      session.generation++
      session.pausedAt = paused ? new Date().toISOString() : undefined
      session.reviewedRevision = undefined
      session.reviewedExitCodes = undefined
      session.reviewedLedger = undefined
    }
    atomic(path, JSON.stringify(entries), raw)
  }
  review(id: string, revision: string, ledger: BotSupervisionDocument, exitCodes: number[]) {
    const { path, raw, entries } = this.sessions()
    const session = entries[id]
    if (!session?.base || session.pausedAt) throw Error('隔离目录已失效')
    session.reviewedExitCodes = exitCodes
    session.reviewedRevision = revision
    session.reviewedLedger = digest(ledger.source)
    atomic(path, JSON.stringify(entries), raw)
  }
  retireTree(id: string) {
    const { path, raw, entries } = this.sessions()
    if (entries[id]?.mode !== 'worktree') return
    delete entries[id]
    atomic(path, JSON.stringify(entries), raw)
  }
  private sessions() {
    const { state } = this.load()
    const path = join(this.data, 'sessions.json')
    const raw = read(path)
    if (state.enabled && raw === undefined)
      throw new BotFileError('INVALID_STATE', '缺少托管会话映射')
    return { path, raw, entries: decode(raw ?? '{}', sessionsSchema), enabled: state.enabled }
  }
  private checkWorktree(path: string | undefined) {
    if (
      !path ||
      !isAbsolute(path) ||
      !directory(path) ||
      [this.root, this.controls[0]].some((base) => path === base || path.startsWith(base + sep))
    )
      unsafe(path ?? 'worktree')
  }
  createManagedSession(
    file: string,
    stepId: string,
    worktreePath?: string,
    base?: string,
    baseHead?: string,
  ) {
    const { task } = this.task(file)
    const step = task.steps.find((step) => step.id === stepId)
    const mode = step?.mode
    if (
      task.status !== 'running' ||
      !step ||
      step.done ||
      step.kind !== 'session' ||
      !(mode === 'readonly' || mode === 'worktree' || mode === 'inplace-locked')
    )
      throw new BotFileError('INVALID_STATE', '步骤不可派发')
    if (mode === 'worktree') this.checkWorktree(worktreePath)
    else if (worktreePath !== undefined) unsafe(worktreePath)
    const { path, raw, entries } = this.sessions()
    const id = 'bot-worker-' + randomUUID()
    const siblings = Object.values(entries).filter((s) => s.taskId === task.id)
    if (siblings.some((s) => s.file !== file || s.pausedAt))
      throw new BotFileError('TASK_IDENTITY_MISMATCH', '事务身份冲突或已被接管')
    entries[id] = {
      file,
      managedBy: 'bot',
      scope: 'project',
      taskId: task.id,
      stepId,
      mode,
      worktreePath,
      slot: this.getState().slots?.worker ?? 'codex',
      base,
      baseHead,
      generation: Math.max(0, ...siblings.map((s) => s.generation)),
    }
    atomic(path, JSON.stringify(entries), raw)
    return id
  }
  getManagedSession(id: string) {
    if (!workerId.safeParse(id).success) return
    const { entries, enabled } = this.sessions()
    const entry = entries[id]
    if (!entry) return
    if (entry.mode === 'worktree') {
      if (this.treeMissing(entry))
        throw new BotFileError('INVALID_STATE', '隔离目录已丢失，请确认重建')
      this.checkWorktree(entry.worktreePath)
    } else if (entry.worktreePath !== undefined) unsafe(entry.worktreePath)
    return { ...entry, rootPath: this.root, enabled }
  }
  assertDispatchable(id: string) {
    const session = this.getManagedSession(id)
    if (!session?.enabled || session.pausedAt)
      throw new BotFileError('SESSION_NOT_MANAGED', '托管会话已失效')
    const { task } = this.task(session.file)
    if (
      task.id !== session.taskId ||
      task.status !== 'running' ||
      !task.steps.some((s) => s.id === session.stepId && !s.done && s.mode === session.mode)
    )
      throw new BotFileError('TASK_IDENTITY_MISMATCH', '事务或步骤已变更')
  }
  /** No await between fencing every sibling and updating the ledger. Failure leaves the fence closed. */
  pauseOnUserTakeover(id: string) {
    const { entries, raw, path, enabled } = this.sessions()
    const session = entries[id]
    if (!workerId.safeParse(id).success || !session)
      throw new BotFileError('SESSION_NOT_MANAGED', '会话不属于项目 Bot')
    const pausedAt = new Date().toISOString()
    for (const item of Object.values(entries)) {
      if (item.taskId !== session.taskId) continue
      item.generation++
      item.pausedAt = pausedAt
    }
    atomic(path, JSON.stringify(entries), raw)
    if (!enabled) return
    // The durable fence is authoritative. Pausing never executes or confirms edited commands.
    try {
      const { task, target, source } = this.readLedger(session.file)
      if (
        task.id !== session.taskId ||
        task.status === 'paused_by_user' ||
        !canTransitionBotStatus(task.status, 'paused_by_user')
      )
        return
      atomic(
        target,
        serializeBotSupervisionFile(task, { status: 'paused_by_user', updated: pausedAt }),
        source,
      )
    } catch (error) {
      // An unsafe, unavailable or concurrently edited ledger cannot prevent cancellation.
      if (error instanceof BotFileError || (error instanceof Error && 'syscall' in error)) return
      throw error
    }
  }
}
