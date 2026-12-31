import { legacyJournalNames } from '../../shared/project-affair/project-affair'
import { historicalAffairNotice } from '../../shared/scheduled-task/project-affair-clock'
import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type {
  CreateProjectAffair,
  ProjectAffairItem,
  ProjectAffairSnapshot,
  SaveProjectPlan,
} from '../../shared/project-affair/project-affair'
import type { FileService } from '../fs/file-service'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'

const periodHeading = /^\uFEFF?##[ \t]+周期[ \t]*\r?$/m
function assertSinglePlan(plan: string) {
  if (periodHeading.test(plan)) throw Error('交办不再支持「## 周期」章节，请使用定时任务')
}
// P2/P3 also store snapshots and receipts in 轮次/. Only P4 used numbered subdirectories.
async function historicalPeriod(dir: string, plan: string, history: string) {
  if (
    periodHeading.test(plan) ||
    / · 第 \d+ 轮 · (手动试跑|定时触发|启动补跑) · 第 \d+ 步 · /u.test(history)
  )
    return true
  const rounds = join(dir, '轮次')
  return (
    (await checkDirectory(rounds)) &&
    (await readdir(rounds)).some((name) => /^R[1-9]\d*$/.test(name))
  )
}
const identityFile = '事务.md'
const maxBytes = 512 * 1024
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : '无法读取交办')
async function entry(path: string) {
  return lstat(path).catch((e) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
}
function folder(root: string, path: string) {
  const dir = dirname(path)
  if (
    dirname(dir) !== join(root, '交办') ||
    basename(dir).startsWith('.') ||
    path !== join(dir, identityFile) ||
    resolve(path) !== path
  )
    throw Error('交办必须位于当前项目的交办目录')
  return dir
}
async function checkDirectory(path: string) {
  const info = await entry(path)
  if (info && !info.isDirectory()) throw Error('交办目录不能是链接或普通文件')
  return !!info
}
async function checkFile(path: string) {
  const info = await entry(path)
  if (!info?.isFile() || info.nlink !== 1 || info.size > maxBytes)
    throw Error(basename(path) + ' 缺失、过大或不是独立文件')
}
export function parseIdentity(text: string) {
  const match =
    /^# ([^\r\n]+)\r?\n\r?\n交办编号：`([\da-f-]+)`\r?\n\r?\n## 你的原话\r?\n([\s\S]+)$/i.exec(text)
  if (
    !match ||
    !z.uuid().safeParse(match[2]).success ||
    !match[1].trim() ||
    match[1].length > 120 ||
    !match[3].trim() ||
    match[3].length > 12004
  )
    throw Error('事务.md 的标题、交办编号或原话无效，请检查原文')
  return { id: match[2].toLowerCase(), title: match[1], goal: match[3].trim() }
}

export function identityText(id: string, title: string, goal: string) {
  return '# ' + title + '\n\n交办编号：`' + id + '`\n\n## 你的原话\n\n' + goal + '\n'
}
export const affairSubdirs = ['轮次', '中间结果', '证据', '产出']
/** Directory format for project affairs. No secondary task index or runner. */
export class ProjectAffairFiles {
  constructor(
    private files: FileService,
    private now: () => Date = () => new Date(),
  ) {}
  private queue = Promise.resolve()
  write<T>(root: string, fn: () => Promise<T>) {
    const expected = workspaceDirectoryIdentity(root, { allowAlias: true })
    const job = this.queue.then(() => {
      if (!expected || expected !== workspaceDirectoryIdentity(root, { allowAlias: true }))
        throw Error('项目目录已经变化')
      return fn()
    })
    this.queue = job.then(
      () => {},
      () => {},
    )
    return job
  }
  private async readFile(path: string) {
    await checkFile(path)
    return this.files.readTextDocument(path)
  }
  private async legacy(dir: string) {
    for (const name of legacyJournalNames) if (await entry(join(dir, name))) return true
    return false
  }
  async list(
    root: string,
    activity?: (
      task: Pick<ProjectAffairSnapshot, 'path' | 'id' | 'history'>,
    ) => Promise<Pick<ProjectAffairItem, 'activity' | 'needsAttention'> | undefined>,
  ): Promise<ProjectAffairItem[]> {
    const base = join(root, '交办')
    if (!(await checkDirectory(base))) return []
    const result: ProjectAffairItem[] = []
    const seen = new Map<string, ProjectAffairItem>()
    const dirs = await readdir(base, { withFileTypes: true })
    for (const item of dirs) {
      if (!item.isDirectory() || item.name.startsWith('.') || item.name === '模板') continue
      const dir = join(base, item.name),
        path = join(dir, identityFile)
      try {
        if ((await this.legacy(dir)) || !(await entry(path))) continue
        const { id, title } = parseIdentity((await this.readFile(path)).content)
        const row: ProjectAffairItem = { path, id, title }
        if (activity) {
          try {
            const history = (await this.readFile(join(dir, '记录.md'))).content
            const plan = (await this.readFile(join(dir, '方案.md'))).content
            if (await historicalPeriod(dir, plan, history)) row.activity = '历史周期交办 · 只读'
            else Object.assign(row, await activity({ id, path, history }))
          } catch {
            row.needsAttention = true
            row.activity = '待你决定 · 请核对记录'
          }
        }
        const previous = seen.get(id)
        if (previous) previous.error = row.error = '交办编号重复，请移走副本后刷新'
        seen.set(id, row)
        result.push(row)
      } catch (e) {
        result.push({ path, title: item.name, id: null, error: errorMessage(e) })
      }
    }
    return result.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  }
  async read(root: string, path: string): Promise<ProjectAffairSnapshot> {
    const dir = folder(root, path)
    const row = (await this.list(root)).find((r) => r.path === path)
    if (!row || row.error) throw Error(row?.error || '交办已移动或不属于当前项目，请刷新列表')
    await checkDirectory(dir)
    const [identity, plan, history, progress] = await Promise.all(
      [identityFile, '方案.md', '记录.md', '进度.md'].map(async (name) => {
        const file = join(dir, name)
        if (name === '进度.md' && !(await entry(file))) return { content: '', hash: '' }
        return this.readFile(file)
      }),
    )
    const fields = parseIdentity(identity.content)
    if (row.id !== fields.id || (await this.legacy(dir))) throw Error('交办身份已变化，请重新打开')
    if (!plan.content.trim() || plan.content.length > 40000)
      throw Error('方案.md 为空或超过 40000 字，请修正后刷新')
    const legacyFiles: NonNullable<ProjectAffairSnapshot['legacyFiles']> = []
    if (history.content.startsWith('# 工作记录\n\n- 迁自旧交办 ')) {
      for (const sub of ['资料', '交付物']) {
        const original = join(dir, sub)
        if (!(await checkDirectory(original))) continue
        for (const file of await readdir(original, { withFileTypes: true })) {
          if (file.isFile() && !file.name.startsWith('.') && /\.md$/i.test(file.name))
            legacyFiles.push({ label: sub + '/' + file.name, path: join(original, file.name) })
        }
      }
    }
    return {
      ...(legacyFiles.length ? { legacyFiles } : {}),
      ...((await historicalPeriod(dir, plan.content, history.content))
        ? { readOnlyReason: historicalAffairNotice }
        : {}),
      ...fields,
      path,
      relativePath: relative(root, path).split(sep).join('/'),
      plan: plan.content,
      hash: plan.hash,
      history: history.content,
      progress: progress.content,
    }
  }
  async authorizeCode(root: string, paths: string[]) {
    for (const name of paths) await this.files.assertWritableTarget(join(root, name))
  }
  async sources(task: ProjectAffairSnapshot) {
    const dir = join(dirname(task.path), '证据')
    if (!(await checkDirectory(dir))) throw Error('请恢复交办下的证据目录')
    const names = (await readdir(dir))
      .filter((n) => !n.startsWith('.') && /\.(md|txt)$/i.test(n))
      .sort()
    if (names.length > 12) throw Error('请将证据目录中的 Markdown 和文本资料精简到 12 份以内')
    const result = []
    let size = 0
    for (const name of names) {
      if (/[\p{Cc}\p{Cf}]/u.test(name)) throw Error('请移除资料文件名中的控制字符')
      const text = (await this.readFile(join(dir, name))).content
      size += Buffer.byteLength(text)
      if (size > 60000) throw Error('本轮资料超过 60 KB，请精简后刷新')
      if (!text.trim()) throw Error('资料为空，请检查 ' + name)
      result.push({ name, text })
    }
    return result
  }
  private async artifact(task: Pick<ProjectAffairSnapshot, 'path'>, key: string) {
    if (!/^(轮次|产出|中间结果)\/[a-f0-9-]{36}\.md$/.test(key)) throw Error('交办文件名无效')
    const path = join(dirname(task.path), key)
    if (!(await checkDirectory(dirname(path)))) throw Error('交办子目录已移动')
    return path
  }
  async artifactText(task: Pick<ProjectAffairSnapshot, 'path'>, key: string) {
    return (await this.readFile(await this.artifact(task, key))).content
  }
  async publish(task: ProjectAffairSnapshot, key: string, text: string) {
    if (task.readOnlyReason) throw Error(task.readOnlyReason)
    if (Buffer.byteLength(text) > maxBytes) throw Error('成果超出单份文档大小限制')
    const path = await this.artifact(task, key)
    if (
      (await entry(path)) ||
      (await this.files.saveTaskMarkdown(path, text, null)).status !== 'saved'
    )
      throw Error('交办文件已存在，保留原件')
  }
  async updateSummary(task: ProjectAffairSnapshot, name: '记录.md' | '进度.md', text: string) {
    if (task.readOnlyReason) throw Error(task.readOnlyReason)
    const path = join(dirname(task.path), name)
    const doc =
      name === '进度.md' && !(await entry(path))
        ? { content: '', hash: null }
        : await this.readFile(path)
    if (
      doc.content !== (name === '记录.md' ? task.history : task.progress) ||
      Buffer.byteLength(text) > maxBytes ||
      (await this.files.saveTaskMarkdown(path, text, doc.hash)).status !== 'saved'
    )
      throw Error(name + ' 已变化或过大，请刷新核对')
  }
  create(root: string, input: CreateProjectAffair) {
    return this.write(root, async () => {
      assertSinglePlan(input.goal)
      if (input.root !== root) throw Error('工作空间已切换')
      const base = join(root, '交办')
      const id = randomUUID()
      const label = input.title
        .replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')
        .replace(/^\.+|[. ]+$/gu, '')
        .trim()
      if (!label || label === '模板' || Buffer.byteLength(label) > 230)
        throw Error('请换一个有效的交办标题')
      if (!(await checkDirectory(base))) await this.files.mkdir(base)
      await checkDirectory(base)
      const stage = join(base, '.new-' + id)
      await this.files.mkdir(stage)
      const documents = {
        [identityFile]: identityText(id, input.title, input.goal),
        '方案.md': `# ${input.title}\n\n## 目标\n\n${input.goal}\n\n## 验收清单\n\n${input.acceptance
          .split(/\r?\n/)
          .map((line) => '- [ ] ' + line)
          .join('\n')}\n\n${
          input.codePaths
            ? '## 代码修改\n\n' +
              input.codePaths
                .split(/\r?\n/)
                .filter((x) => x.trim())
                .map((x) => '- ' + x.trim())
                .join('\n') +
              '\n\n## 执行计划\n\n1. 在隔离副本中修改并验证代码'
            : '## 执行计划\n\n1. 整理资料与要求\n2. 准备交付物\n3. 逐项核对验收清单'
        }\n`,
        '进度.md':
          '# 进度\n\n手动讨论 · 尚未启动自动执行\n\n[方案](方案.md) · [工作记录](记录.md) · [产出](产出/)\n',
        '记录.md': `# 工作记录\n\n- ${this.now().toISOString()} · 用户创建交办\n`,
      }
      for (const name of affairSubdirs) await this.files.mkdir(join(stage, name))
      for (const [name, content] of Object.entries(documents)) {
        const saved = await this.files.saveTaskMarkdown(join(stage, name), content, null)
        if (saved.status !== 'saved') throw Error('创建交办时发生冲突')
      }
      for (let n = 1; n <= 999; n++) {
        const target = join(base, n === 1 ? label : label + ' (' + n + ')')
        if (await entry(target)) continue
        await this.files.rename(stage, target)
        return this.read(root, join(target, identityFile))
      }
      throw Error('同名交办太多，请换一个标题')
    })
  }
  save(root: string, input: SaveProjectPlan) {
    return this.write(root, async () => {
      const original = await this.read(root, input.path)
      if (original.readOnlyReason) throw Error(original.readOnlyReason)
      assertSinglePlan(input.plan)
      if (original.id !== input.id || original.hash !== input.expectedHash)
        throw Error('方案已在外部变化，原稿已保留，请核对磁盘版本')
      const dir = dirname(input.path)
      const result = await this.files.saveTaskMarkdown(
        join(dir, '方案.md'),
        input.plan,
        input.expectedHash,
      )
      if (result.status !== 'saved') throw Error('方案已在外部变化，原稿已保留')
      let warning: string | undefined
      try {
        const path = join(dir, '记录.md')
        const log = await this.readFile(path)
        const line = `${log.content.endsWith('\n') ? '' : '\n'}- ${this.now().toISOString()} · 用户保存方案 · ${result.snapshot.hash}\n`
        if (
          log.content !== original.history ||
          Buffer.byteLength(log.content + line) > maxBytes ||
          (await this.files.saveTaskMarkdown(path, log.content + line, log.hash)).status !== 'saved'
        )
          throw Error('工作记录发生变化')
      } catch (e) {
        warning = '方案已保存，未能追加记录：' + errorMessage(e)
      }
      return { ...(await this.read(root, input.path)), warning }
    })
  }
}
