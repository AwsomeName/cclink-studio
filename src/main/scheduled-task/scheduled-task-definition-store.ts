import { randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  MAX_INSTRUCTION_LENGTH,
  materializeScheduledTaskDefinition,
  parseStoredScheduledTaskDefinition,
  parseScheduledTaskId,
} from '../../shared/scheduled-task/scheduled-task-schema'
import type {
  ScheduledTaskDefinition,
  ScheduledTaskDefinitionIssue,
  ScheduledTaskDefinitionSource,
  StoredScheduledTaskDefinitionV2,
} from '../../shared/scheduled-task/scheduled-task-types'
import { type ScheduledTaskAgentRunnerOptions } from './scheduled-task-agent-runner'
import { computeScheduledTaskExecutionDigest } from './scheduled-task-definition-digest'
import {
  composeDiaryInstruction,
  dailyDraftDirectory,
  isDailyDiaryDraft,
  isLocalTaskInstructionPath,
  parseTaskInstructionPointer,
  splitDiaryInstruction,
  taskInstructionPath,
} from '../../shared/scheduled-task/task-instruction-file'
import { updateCclinkStudioExcludeBlock } from '../git/cclink-studio-path-policy'
import {
  type DefinitionMigrationJournal,
  ScheduledTaskServiceError,
  definitionRelativePath,
  shortId,
  toStoredDefinition,
  normalizeInstruction,
  toPortableStoredDefinition,
  hashContents,
  parseDefinitionMigrationJournal,
  isMissingFileError,
  serializeTaskJson,
} from './scheduled-task-storage-codec'

interface DefinitionListReadResult {
  definitions: ScheduledTaskDefinition[]
  issues: ScheduledTaskDefinitionIssue[]
}

export class ScheduledTaskDefinitionStore {
  constructor(
    private readonly homePath: string,
    private readonly now: () => number,
    private readonly getProjectId: (path: string) => Promise<string | null>,
    private readonly editorSessionState?: ScheduledTaskAgentRunnerOptions['editorSessionState'],
  ) {}
  async importShared(
    workspacePath: string,
    tasks: StoredScheduledTaskDefinitionV2[],
    existing: DefinitionListReadResult,
  ) {
    const directory = definitionsDirectory(workspacePath, 'shared')
    let parent = workspacePath
    for (const name of ['.cclink-studio', 'shared', 'scheduled-tasks']) {
      parent = join(parent, name)
      await mkdir(parent).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      })
      const metadata = await lstat(parent)
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw Error('任务目录不是普通目录')
    }
    await assertDefinitionDirectorySafe(workspacePath, directory)
    const known = [...existing.definitions]
    for (const task of tasks) {
      if (known.some((item) => item.id === task.id)) continue
      const definition = materializeScheduledTaskDefinition(
        task,
        workspacePath,
        'shared',
        computeScheduledTaskExecutionDigest(task),
      )
      const stored = toStoredDefinition(
        await this.giveInstructionFile(workspacePath, definition, known),
      )
      known.push(definition)
      await writeFile(join(directory, task.id + '.json'), serializeTaskJson(stored), {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      })
    }
  }
  async deleteDefinition(workspacePath: string, definition: ScheduledTaskDefinition) {
    await unlink(
      join(definitionsDirectory(workspacePath, definition.source), definition.id + '.json'),
    )
  }
  async removeInstructionFile(workspacePath: string, taskId: string, path: string) {
    const contents = await readInstructionFile(workspacePath, path)
    await this.backupInstruction(workspacePath, taskId, contents)
    await unlink(join(workspacePath, path))
  }
  inspectDefinitions(workspacePath: string) {
    return this.collectDefinitions(workspacePath, false)
  }
  readDefinitions(workspacePath: string) {
    return this.collectDefinitions(workspacePath, true)
  }
  private async collectDefinitions(
    workspacePath: string,
    recover: boolean,
  ): Promise<DefinitionListReadResult> {
    if (!recover) {
      const pending = await readdir(
        join(workspacePath, '.cclink-studio', 'scheduled-task-migrations'),
      ).catch((error) => {
        if (isMissingFileError(error)) return []
        throw error
      })
      if (pending.some((name) => name.endsWith('.json')))
        throw new Error('原任务存在待处理转换，请在原空间处理后重新读取')
    }
    const migrationIssues = recover ? await this.recoverDefinitionMigrations(workspacePath) : []
    const blockedTaskIds = new Set(migrationIssues.flatMap((issue) => issue.taskId ?? []))
    const candidates = new Map<
      string,
      Array<{ source: ScheduledTaskDefinitionSource; filePath: string; relativePath: string }>
    >()
    const issues: ScheduledTaskDefinitionIssue[] = [...migrationIssues]
    for (const source of ['local', 'shared'] as const) {
      const directory = definitionsDirectory(workspacePath, source)
      let entries
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (isMissingFileError(error)) continue
        throw error
      }
      for (const entry of entries) {
        if (!entry.name.endsWith('.json')) continue
        const relativePath = definitionRelativePath(source, entry.name)
        if (!entry.isFile()) {
          issues.push({
            relativePath,
            kind: 'invalid-definition',
            message: '任务定义必须是普通 JSON 文件，不能是目录或符号链接',
          })
          continue
        }
        let taskId: string
        try {
          taskId = parseScheduledTaskId(entry.name.slice(0, -5))
        } catch {
          issues.push({
            relativePath,
            kind: 'invalid-definition',
            message: '任务定义文件名不是合法任务 ID',
          })
          continue
        }
        const values = candidates.get(taskId) ?? []
        values.push({ source, filePath: join(directory, entry.name), relativePath })
        candidates.set(taskId, values)
      }
    }

    const definitions: ScheduledTaskDefinition[] = []
    for (const [taskId, values] of candidates) {
      if (blockedTaskIds.has(taskId)) continue
      if (values.length !== 1) {
        issues.push({
          taskId,
          relativePath: values.map((value) => value.relativePath).join(', '),
          kind: 'duplicate-definition',
          message: '同一任务同时存在本机和共享定义，已禁止调度',
        })
        continue
      }
      try {
        definitions.push(
          await this.readDefinitionFile(
            workspacePath,
            taskId,
            values[0].source,
            values[0].filePath,
          ),
        )
      } catch (error) {
        issues.push({
          taskId,
          relativePath: values[0].relativePath,
          kind: 'invalid-definition',
          message: error instanceof Error ? error.message : '任务定义不可读取',
        })
      }
    }
    return { definitions, issues }
  }

  async readDefinition(workspacePath: string, taskId: string): Promise<ScheduledTaskDefinition> {
    parseScheduledTaskId(taskId)
    const migrationIssues = await this.recoverDefinitionMigrations(workspacePath)
    if (migrationIssues.some((issue) => issue.taskId === taskId)) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_DEFINITION_CONFLICT',
        '任务定义转换存在冲突，已禁止调度',
        '保留两份定义并手动解决转换冲突',
      )
    }
    const matches: Array<{ source: ScheduledTaskDefinitionSource; filePath: string }> = []
    for (const source of ['local', 'shared'] as const) {
      const filePath = join(definitionsDirectory(workspacePath, source), `${taskId}.json`)
      try {
        const metadata = await lstat(filePath)
        if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('任务定义不是普通文件')
        matches.push({ source, filePath })
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_STORE_INVALID',
            '定时任务定义不可读取',
            '检查任务定义是否为普通 JSON 文件',
          )
        }
      }
    }
    if (matches.length > 1) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_DEFINITION_CONFLICT',
        '同一任务同时存在本机和共享定义，已禁止调度',
        '保留两份文件并手动选择正确版本后再删除另一份',
      )
    }
    if (matches.length === 0) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_NOT_FOUND',
        '定时任务不存在',
        '刷新侧栏后重试',
      )
    }
    try {
      return await this.readDefinitionFile(
        workspacePath,
        taskId,
        matches[0].source,
        matches[0].filePath,
      )
    } catch (error) {
      if (isMissingFileError(error)) {
        throw new ScheduledTaskServiceError(
          'SCHEDULED_TASK_NOT_FOUND',
          '定时任务不存在',
          '刷新侧栏后重试',
        )
      }
      if (error instanceof ScheduledTaskServiceError) throw error
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_STORE_INVALID',
        '定时任务定义不可读取',
        '检查工作空间中的任务定义文件后重试',
      )
    }
  }

  async writeDefinition(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
    previousSource?: ScheduledTaskDefinitionSource,
  ): Promise<void> {
    const directory = definitionsDirectory(workspacePath, definition.source)
    const filePath = join(directory, `${definition.id}.json`)
    const backupPath = `${filePath}.bak`
    const tempPath = `${filePath}.${process.pid}.tmp`
    try {
      await mkdir(directory, { recursive: true })
      await assertDefinitionDirectorySafe(workspacePath, directory)
      await this.ensureDefinitionExcluded(workspacePath)
      const stored = toStoredDefinition(definition)
      const serialized = serializeTaskJson(stored)
      if (previousSource && previousSource !== definition.source) {
        await this.convertDefinition(workspacePath, definition, previousSource, serialized)
        return
      }
      try {
        if ((await stat(filePath)).isFile()) await copyFile(filePath, backupPath)
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
      await writeFile(tempPath, serialized, 'utf-8')
      await rename(tempPath, filePath)
    } catch (error) {
      console.error('[ScheduledTaskService] 定时任务定义写入失败:', error)
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_WRITE_FAILED',
        '定时任务定义写入失败',
        '确认工作空间可写且磁盘空间充足后重试',
      )
    }
  }

  private async readDefinitionFile(
    workspacePath: string,
    taskId: string,
    source: ScheduledTaskDefinitionSource,
    filePath: string,
  ): Promise<ScheduledTaskDefinition> {
    await assertDefinitionPathSafe(workspacePath, source, filePath)
    const contents = await readFile(filePath, 'utf-8')
    if (Buffer.byteLength(contents, 'utf-8') > 128 * 1024) throw new Error('任务定义超过 128 KiB')
    const stored = parseStoredScheduledTaskDefinition(JSON.parse(contents))
    if (stored.id !== taskId) throw new Error('任务定义 ID 与文件名不匹配')
    if (source === 'shared' && stored.schemaVersion !== 2) {
      throw new Error('共享任务只允许可移植的 v2 定义')
    }
    const portable = stored.schemaVersion === 1 ? toPortableStoredDefinition(stored) : stored
    const definition = materializeScheduledTaskDefinition(
      portable,
      workspacePath,
      source,
      computeScheduledTaskExecutionDigest(portable),
    )
    const instructionFile = parseTaskInstructionPointer(portable.instruction)
    if (!instructionFile) return definition
    definition.instructionFile = instructionFile
    try {
      definition.instruction = await readInstructionFile(workspacePath, instructionFile)
    } catch (error) {
      definition.instruction = ''
      definition.instructionProblem = isMissingFileError(error)
        ? `找不到任务内容文件 ${instructionFile}`
        : `任务内容文件 ${instructionFile} 不可用：${error instanceof Error ? error.message : String(error)}`
    }
    return definition
  }

  /**
   * Writes the task's instruction to its Markdown file, choosing the file for a task that has none.
   * The caller stores the returned definition; until then nothing refers to a newly made file.
   */
  async giveInstructionFile(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
    others: ScheduledTaskDefinition[],
    previousInstruction?: string,
  ): Promise<ScheduledTaskDefinition> {
    let instruction = normalizeInstruction(definition.instruction)
    if (!definition.instructionFile && isDailyDiaryDraft(definition)) {
      const directory = dailyDraftDirectory(definition)
      const template = await readInstructionFile(
        workspacePath,
        legacyDiaryTemplatePath(definition),
      ).catch(() => null)
      instruction = composeDiaryInstruction(instruction, directory, template)
    }
    if (instruction.length > MAX_INSTRUCTION_LENGTH)
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_INVALID',
        `任务内容超过 ${MAX_INSTRUCTION_LENGTH} 字`,
        '缩短任务内容后重试',
      )
    let path = definition.instructionFile
    if (!path) {
      const taken = new Set(
        others.filter((item) => item.id !== definition.id).map((item) => item.instructionFile),
      )
      for (const suffix of ['', ` ${shortId(definition.id)}`]) {
        const candidate = taskInstructionPath(definition.title, definition.source, suffix)
        if (taken.has(candidate)) continue
        const existing = await readInstructionFile(workspacePath, candidate).catch((error) =>
          isMissingFileError(error) ? null : undefined,
        )
        // Same text: another computer already moved this task here.
        if (existing === null || existing === instruction) {
          path = candidate
          break
        }
      }
      if (!path) throw new Error(`定时任务文件夹里已有同名文件：${definition.title}`)
    }
    if (isLocalTaskInstructionPath(path)) await this.ensureDefinitionExcluded(workspacePath)
    await this.writeInstructionFile(workspacePath, definition.id, path, instruction, {
      changed: previousInstruction !== instruction,
    })
    const next: ScheduledTaskDefinition = { ...definition, instruction, instructionFile: path }
    next.executionDigest = computeScheduledTaskExecutionDigest(toStoredDefinition(next))
    return next
  }

  private async writeInstructionFile(
    workspacePath: string,
    taskId: string,
    path: string,
    instruction: string,
    { changed }: { changed: boolean },
  ): Promise<void> {
    const filePath = join(workspacePath, path)
    const current = await readInstructionFile(workspacePath, path).catch((error) => {
      // Missing or emptied files are simply written again; anything else is not ours to replace.
      if (isMissingFileError(error) || error instanceof EmptyInstructionError) return null
      throw error
    })
    if (current === instruction) return
    if (changed && current !== null) {
      const session = await this.editorSessionState?.(filePath).catch(() => null)
      if (session?.dirty || session?.conflict)
        throw new ScheduledTaskServiceError(
          'SCHEDULED_TASK_REVISION_CONFLICT',
          `你正在编辑器里修改 ${path}，未覆盖`,
          '先保存或放弃编辑器里的修改，再保存任务',
        )
    }
    let parent = workspacePath
    for (const part of dirname(path).split('/')) {
      parent = join(parent, part)
      await mkdir(parent).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
      const metadata = await lstat(parent)
      if (!metadata.isDirectory() || metadata.isSymbolicLink())
        throw new Error('定时任务文件夹不是普通目录')
    }
    await this.backupInstruction(workspacePath, taskId, current)
    await writeTextAtomically(filePath, `${instruction}\n`)
  }

  /** One previous copy per task, next to this computer's private task data. */
  private async backupInstruction(
    workspacePath: string,
    taskId: string,
    contents: string | null,
  ): Promise<void> {
    if (contents === null) return
    const directory = definitionsDirectory(workspacePath, 'local')
    await mkdir(directory, { recursive: true })
    await assertDefinitionDirectorySafe(workspacePath, directory)
    await writeTextAtomically(join(directory, `${taskId}.md.bak`), `${contents}\n`)
  }

  async ensureDefinitionExcluded(workspacePath: string): Promise<void> {
    const dotGitPath = join(workspacePath, '.git')
    let dotGitStat
    try {
      dotGitStat = await stat(dotGitPath)
    } catch (error) {
      if (isMissingFileError(error)) return
      throw error
    }

    let gitDirectory: string
    if (dotGitStat.isDirectory()) {
      gitDirectory = await realpath(dotGitPath)
    } else if (dotGitStat.isFile()) {
      const pointer = (await readFile(dotGitPath, 'utf-8')).trim()
      const match = /^gitdir:\s*(.+)$/i.exec(pointer)
      if (!match || pointer.length > 4096) throw new Error('Git worktree 元数据无效')
      const candidate = match[1]
      gitDirectory = await realpath(
        isAbsolute(candidate) ? candidate : resolve(workspacePath, candidate),
      )
      try {
        const commonDirectory = (await readFile(join(gitDirectory, 'commondir'), 'utf-8')).trim()
        if (commonDirectory) {
          gitDirectory = await realpath(
            isAbsolute(commonDirectory) ? commonDirectory : resolve(gitDirectory, commonDirectory),
          )
        }
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
    } else {
      return
    }

    const canonicalHomePath = await realpath(this.homePath)
    if (!isPathWithin(canonicalHomePath, gitDirectory)) {
      throw new Error('Git 元数据不在用户主目录下')
    }
    const excludePath = join(gitDirectory, 'info', 'exclude')
    await mkdir(dirname(excludePath), { recursive: true })
    let current = ''
    try {
      current = await readFile(excludePath, 'utf-8')
    } catch (error) {
      if (!isMissingFileError(error)) throw error
    }
    const next = updateCclinkStudioExcludeBlock(current)
    if (next === current) return
    if (current) await copyFile(excludePath, `${excludePath}.cclink-studio.bak`)
    const tempExcludePath = `${excludePath}.${process.pid}.cclink-studio.tmp`
    await writeFile(tempExcludePath, next, 'utf-8')
    await rename(tempExcludePath, excludePath)
  }

  private async convertDefinition(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
    previousSource: ScheduledTaskDefinitionSource,
    targetContents: string,
  ): Promise<void> {
    const sourcePath = join(
      definitionsDirectory(workspacePath, previousSource),
      `${definition.id}.json`,
    )
    const targetPath = join(
      definitionsDirectory(workspacePath, definition.source),
      `${definition.id}.json`,
    )
    const migrationDirectory = join(workspacePath, '.cclink-studio', 'scheduled-task-migrations')
    const journalPath = join(migrationDirectory, `${definition.id}.json`)
    const backupPath = join(migrationDirectory, `${definition.id}.source.bak`)
    await assertDefinitionPathSafe(workspacePath, previousSource, sourcePath)
    await assertDefinitionDirectorySafe(workspacePath, dirname(targetPath))
    const sourceContents = await readFile(sourcePath, 'utf-8')
    const workspaceId = await this.getProjectId(workspacePath)
    if (!workspaceId) throw new Error('工作空间身份不可用')
    const journal: DefinitionMigrationJournal = {
      schemaVersion: 1,
      operationId: randomUUID(),
      workspaceId,
      taskId: definition.id,
      from: previousSource,
      to: definition.source,
      sourceRelativePath: definitionRelativePath(previousSource, `${definition.id}.json`),
      sourceBackupRelativePath: `.cclink-studio/scheduled-task-migrations/${definition.id}.source.bak`,
      targetRelativePath: definitionRelativePath(definition.source, `${definition.id}.json`),
      sourceRevision: definition.revision - 1,
      sourceFileSha256: hashContents(sourceContents),
      targetRevision: definition.revision,
      targetFileSha256: hashContents(targetContents),
      phase: 'prepared',
      createdAt: this.now(),
    }
    await mkdir(migrationDirectory, { recursive: true })
    await assertDefinitionDirectorySafe(workspacePath, migrationDirectory)
    await writeFile(backupPath, sourceContents, { encoding: 'utf-8', mode: 0o600 })
    await writeJsonAtomically(journalPath, journal)
    await mkdir(dirname(targetPath), { recursive: true })
    await writeTextAtomically(targetPath, targetContents)
    journal.phase = 'target-written'
    await writeJsonAtomically(journalPath, journal)
    await unlink(sourcePath)
    journal.phase = 'source-removed'
    await writeJsonAtomically(journalPath, journal)
    await unlink(backupPath).catch((error) => {
      if (!isMissingFileError(error)) throw error
    })
    await unlink(journalPath)
  }

  private async recoverDefinitionMigrations(
    workspacePath: string,
  ): Promise<ScheduledTaskDefinitionIssue[]> {
    const directory = join(workspacePath, '.cclink-studio', 'scheduled-task-migrations')
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isMissingFileError(error)) return []
      throw error
    }
    const issues: ScheduledTaskDefinitionIssue[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const journalPath = join(directory, entry.name)
      let journal: DefinitionMigrationJournal
      try {
        journal = parseDefinitionMigrationJournal(JSON.parse(await readFile(journalPath, 'utf-8')))
      } catch (error) {
        issues.push({
          relativePath: `.cclink-studio/scheduled-task-migrations/${entry.name}`,
          kind: 'migration-conflict',
          message: error instanceof Error ? error.message : '转换日志损坏',
        })
        continue
      }
      const sourcePath = join(workspacePath, journal.sourceRelativePath)
      const targetPath = join(workspacePath, journal.targetRelativePath)
      const sourceContents = await readOptionalRegularFile(sourcePath)
      const targetContents = await readOptionalRegularFile(targetPath)
      const sourceMatches =
        sourceContents !== null && hashContents(sourceContents) === journal.sourceFileSha256
      const targetMatches =
        targetContents !== null && hashContents(targetContents) === journal.targetFileSha256

      if (
        sourceContents !== null &&
        targetContents === null &&
        sourceMatches &&
        journal.phase === 'prepared'
      ) {
        await cleanupConversionTemps(targetPath)
        await this.cleanupMigrationJournal(workspacePath, journal, journalPath)
        continue
      }
      if (sourceContents !== null && targetContents !== null && sourceMatches && targetMatches) {
        await unlink(sourcePath)
        await this.cleanupMigrationJournal(workspacePath, journal, journalPath)
        continue
      }
      if (sourceContents === null && targetContents !== null && targetMatches) {
        await cleanupConversionTemps(targetPath)
        await this.cleanupMigrationJournal(workspacePath, journal, journalPath)
        continue
      }
      issues.push({
        taskId: journal.taskId,
        relativePath: `.cclink-studio/scheduled-task-migrations/${entry.name}`,
        kind: 'migration-conflict',
        message: '转换源或目标 hash 不匹配，已保留两份文件并禁止调度',
      })
    }
    return issues
  }

  private async cleanupMigrationJournal(
    workspacePath: string,
    journal: DefinitionMigrationJournal,
    journalPath: string,
  ): Promise<void> {
    await cleanupConversionTemps(join(workspacePath, journal.targetRelativePath))
    await unlink(join(workspacePath, journal.sourceBackupRelativePath)).catch((error) => {
      if (!isMissingFileError(error)) throw error
    })
    await unlink(journalPath)
  }
}
function definitionsDirectory(
  workspacePath: string,
  source: ScheduledTaskDefinitionSource,
): string {
  return source === 'local'
    ? join(workspacePath, '.cclink-studio', 'scheduled-tasks')
    : join(workspacePath, '.cclink-studio', 'shared', 'scheduled-tasks')
}

function isPathWithin(rootPath: string, candidatePath: string): boolean {
  const root = resolve(rootPath)
  const candidate = resolve(candidatePath)
  return candidate === root || candidate.startsWith(`${root}${sep}`)
}

async function assertDefinitionDirectorySafe(
  workspacePath: string,
  directory: string,
): Promise<void> {
  const canonicalWorkspace = await realpath(workspacePath)
  const canonicalDirectory = await realpath(directory)
  if (!isPathWithin(canonicalWorkspace, canonicalDirectory)) {
    throw new Error('任务定义目录通过符号链接逃逸工作空间')
  }
}

async function assertDefinitionPathSafe(
  workspacePath: string,
  source: ScheduledTaskDefinitionSource,
  filePath: string,
): Promise<void> {
  const directory = definitionsDirectory(workspacePath, source)
  await assertDefinitionDirectorySafe(workspacePath, directory)
  const metadata = await lstat(filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('任务定义不是普通文件')
  const canonicalDirectory = await realpath(directory)
  const canonicalFile = await realpath(filePath)
  if (!isPathWithin(canonicalDirectory, canonicalFile)) {
    throw new Error('任务定义通过符号链接逃逸定义目录')
  }
}

class EmptyInstructionError extends Error {}

/** Reads a task's Markdown as an ordinary file inside the workspace, never through a link. */
async function readInstructionFile(workspacePath: string, path: string): Promise<string> {
  const filePath = join(workspacePath, path)
  const metadata = await lstat(filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('不是普通文件')
  if (metadata.size > 128 * 1024) throw new Error('超过 128 KiB')
  const directory = await realpath(dirname(filePath))
  if (directory !== join(await realpath(workspacePath), dirname(path)))
    throw new Error('通过符号链接指向了别处')
  const text = normalizeInstruction(await readFile(filePath, 'utf-8'))
  if (!text) throw new EmptyInstructionError('内容为空')
  if (text.length > MAX_INSTRUCTION_LENGTH) throw new Error(`超过 ${MAX_INSTRUCTION_LENGTH} 字`)
  return text
}

const legacyDiaryTemplatePath = (definition: ScheduledTaskDefinition): string =>
  `${dailyDraftDirectory(definition)}/模板/日记模板.md`

/**
 * Once a stored task holds the old template's text, that file no longer has any effect; its name
 * says so instead of inviting edits that would be ignored. Nothing is deleted.
 */
export async function retireLegacyDiaryTemplate(
  workspacePath: string,
  definition: ScheduledTaskDefinition,
): Promise<void> {
  if (!definition.instructionFile || !isDailyDiaryDraft(definition)) return
  const path = legacyDiaryTemplatePath(definition)
  const text = await readInstructionFile(workspacePath, path).catch(() => null)
  if (text === null || splitDiaryInstruction(definition.instruction).template !== text) return
  const source = join(workspacePath, path)
  const target = join(
    dirname(source),
    `旧日记模板（已并入 ${definition.instructionFile.replaceAll('/', '-').replace(/\.md$/, '')}）.md`,
  )
  try {
    await lstat(target)
  } catch (error) {
    if (isMissingFileError(error)) await rename(source, target).catch(() => undefined)
  }
}

async function writeTextAtomically(filePath: string, contents: string): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tempPath, contents, 'utf-8')
  await rename(tempPath, filePath)
}

async function writeJsonAtomically(filePath: string, value: unknown): Promise<void> {
  await writeTextAtomically(filePath, serializeTaskJson(value))
}

async function readOptionalRegularFile(filePath: string): Promise<string | null> {
  try {
    const metadata = await lstat(filePath)
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('转换文件不是普通文件')
    return await readFile(filePath, 'utf-8')
  } catch (error) {
    if (isMissingFileError(error)) return null
    throw error
  }
}

async function cleanupConversionTemps(targetPath: string): Promise<void> {
  let entries
  try {
    entries = await readdir(dirname(targetPath), { withFileTypes: true })
  } catch (error) {
    if (isMissingFileError(error)) return
    throw error
  }
  const prefix = `${basename(targetPath)}.`
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.tmp')) continue
    await unlink(join(dirname(targetPath), entry.name))
  }
}
