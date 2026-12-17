import { z } from 'zod'
import { dialog, type BrowserWindow } from 'electron'
import { dirname, join } from 'node:path'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { FileService } from '../fs/file-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { foodPurchaseValuesSchema, foodPurchasePatchSchema } from '../../shared/diet/food-purchase'
import { dietExtractInputSchema } from '../../shared/diet/diary-diet-extract'
import { techDailyReportPath } from '../../shared/techdaily/techdaily-types'
import { ProjectProblem } from './personal-project'
import { SpaceDocuments, type SpaceFolders } from './space-documents'
import type { SpaceIntent } from '../../shared/ipc/personal-app'
export type SpaceServices = Pick<
  CclinkStudioRuntimeState,
  | 'diaryDietExtractor'
  | 'editorModule'
  | 'foodPurchaseService'
  | 'dietService'
  | 'scheduledTaskService'
  | 'techDailyService'
>
const path = z.string().max(1024)
const id = z.string().min(1).max(160)
const day = z.string().date()
const request = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), path }).strict(),
  z.object({ op: z.literal('read'), path }).strict(),
  z
    .object({
      op: z.literal('save'),
      path,
      content: z.string(),
      hash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .nullable(),
    })
    .strict(),
  z.object({ op: z.literal('open'), path }).strict(),
  z
    .object({
      op: z.literal('rename'),
      path,
      name: z
        .string()
        .max(140)
        .regex(/^[^/\\]+\.md$/),
    })
    .strict(),
  z.object({ op: z.literal('trash'), path }).strict(),
  z.object({ op: z.literal('prepare') }).strict(),
  z.object({ op: z.literal('calendar'), dates: z.array(day).max(5000), today: day }).strict(),
  z.object({ op: z.literal('tasks') }).strict(),
  z.object({ op: z.literal('task'), id }).strict(),
  z.object({ op: z.literal('drafts'), paths: z.array(path).max(500) }).strict(),
  z.object({ op: z.literal('ask'), text: z.string().min(1).max(4096) }).strict(),
  z.object({ op: z.literal('sync') }).strict(),
  z
    .object({
      op: z.literal('setupTasks'),
      kind: z.enum(['all', 'weekly', 'monthly', 'yearly', 'import']),
    })
    .strict(),
  z.object({ op: z.literal('taskRun'), id }).strict(),
  z.object({ op: z.literal('taskCancel'), id }).strict(),
  z.object({ op: z.literal('taskDelete'), id, revision: z.number().int().positive() }).strict(),
  z.object({ op: z.literal('reportGenerate'), overwrite: z.boolean() }).strict(),
  z.object({ op: z.literal('reportStop') }).strict(),
  z.object({ op: z.literal('recommend') }).strict(),
  z.object({ op: z.literal('settings') }).strict(),
  z
    .object({
      op: z.literal('navigate'),
      page: z.enum([
        '今天',
        '日记',
        '计划',
        '主页',
        '定时整理',
        '事务',
        '饮食',
        '财务',
        '心理',
        '健康',
        '科技日报',
      ]),
      date: day.optional(),
    })
    .strict(),
  z.object({ op: z.literal('reportMonth'), month: z.string().regex(/^\d{4}-\d\d$/) }).strict(),
  z.object({ op: z.literal('reportStatus') }).strict(),
  z.object({ op: z.literal('reportRun'), day }).strict(),
  z.object({ op: z.literal('meals'), diaries: dietExtractInputSchema.shape.diaries }).strict(),
  z.object({ op: z.literal('diet') }).strict(),
  z.object({ op: z.literal('purchases') }).strict(),
  z.object({ op: z.literal('purchaseFile') }).strict(),
  z.object({ op: z.literal('purchaseAdd'), values: foodPurchaseValuesSchema }).strict(),
  z.object({ op: z.literal('purchaseUpdate'), id, patch: foodPurchasePatchSchema }).strict(),
  z.object({ op: z.literal('purchaseRemove'), id }).strict(),
])
export class SpaceApi {
  private docs: SpaceDocuments
  private confirming = false
  constructor(
    private win: BrowserWindow,
    private root: string,
    private cfg: SpaceFolders,
    private files: FileService,
    private spaces: WorkspaceStateService,
    private runtime: SpaceServices,
    private active: () => boolean,
    private intent: (value: SpaceIntent) => void,
  ) {
    this.docs = new SpaceDocuments(root, cfg, files, active)
  }
  private async confirm(detail: string) {
    if (this.confirming) throw new ProjectProblem('请先处理上一个请求')
    this.confirming = true
    try {
      const { response } = await dialog.showMessageBox(this.win, {
        message: '个性化页面请求操作',
        detail,
        buttons: ['取消', '继续'],
        cancelId: 0,
        defaultId: 0,
      })
      if (response !== 1 || !this.active()) throw new ProjectProblem('操作已取消')
    } finally {
      this.confirming = false
    }
  }
  private async writable(path: string) {
    const target = await this.docs.target(path)
    const state = await this.runtime.editorModule?.querySessionState(target)
    if (!state || state.dirty || state.conflict)
      throw new ProjectProblem('请先在 Studio 中保存或处理编辑冲突')
    if (!this.active()) throw new ProjectProblem('页面已关闭')
  }
  async run(body: unknown) {
    const parsed = request.safeParse(body)
    if (!parsed.success || !this.active()) throw new ProjectProblem('当前应用无权执行此操作')
    const r = parsed.data
    const { root: workspacePath, docs } = this
    const {
      scheduledTaskService: tasks,
      techDailyService: reports,
      foodPurchaseService: food,
      dietService: diet,
    } = this.runtime
    if (r.op === 'purchases' || r.op.startsWith('purchase')) {
      await docs.target('食物采购.md')
      if (r.op !== 'purchases') await this.writable('食物采购.md')
    }
    switch (r.op) {
      case 'read':
        return docs.read(r.path)
      case 'list':
        return docs.list(r.path)
      case 'save': {
        if (r.path === '食物采购.md') break
        await this.writable(r.path)
        if (r.path.includes('/')) {
          // A change to a shareable document must be visible outside the guest.
          const old = r.hash === null ? '' : (await docs.read(r.path)).content
          let start = 0,
            end = 0
          while (start < old.length && old[start] === r.content[start]) start++
          while (
            end < Math.min(old.length, r.content.length) - start &&
            old.at(-end - 1) === r.content.at(-end - 1)
          )
            end++
          const added = r.content.slice(start, r.content.length - end)
          const removed = old.slice(start, old.length - end)
          if (added.length + removed.length > 3000 || added.includes('\0'))
            throw new ProjectProblem('大段变更请在完整编辑器中处理')
          await this.confirm(
            '保存到 ' +
              r.path +
              '？日记、计划或日报可能按现有设置同步。\n' +
              (removed ? '移除内容\n' + removed + '\n' : '') +
              (added ? '写入内容\n' + added : ''),
          )
          await this.writable(r.path)
        }
        return docs.save(r.path, r.content, r.hash)
      }
      case 'prepare': {
        await this.confirm('在日记目录创建今天的空白日记。')
        const diary = (await this.spaces.getWorkspaceSettings(workspacePath)).settings.diary
        if (diary?.directory !== this.cfg.directory || !this.active()) break
        const result = await this.spaces.diaryDocument({ action: 'prepare', workspacePath })
        return { ...result, path: '/space/' + result.path.slice(workspacePath.length + 1) }
      }
      case 'rename':
      case 'trash': {
        if (!r.path.startsWith(this.cfg.planDirectory + '/长期/')) break
        const documentPath = await docs.target(r.path)
        if (r.op === 'rename') {
          const target = await docs.target(join(dirname(r.path), r.name))
          await this.confirm('将 ' + r.path + ' 重命名为 ' + r.name)
          await this.writable(r.path)
          await this.files.rename(documentPath, target)
          return true
        }
        await this.confirm('将 ' + r.path + ' 移入废纸篓')
        await this.writable(r.path)
        const result = await this.files.trashMarkdownDocument({
          workspacePath,
          documentPath,
          includeAssets: false,
        })
        if (result.failedPaths.length) throw new ProjectProblem('移入废纸篓失败')
        return { trashedPaths: ['/space/' + r.path], failedPaths: [] }
      }
      case 'open':
        await docs.read(r.path)
        await this.confirm('用 Studio 编辑器打开 ' + r.path)
        await docs.target(r.path)
        this.intent({ op: 'open', path: r.path })
        return true
      case 'ask':
        await this.confirm('将以下文字填入对话框，仍需手动发送。\n' + r.text)
        this.intent(r)
        return true
      case 'calendar':
      case 'sync':
      case 'settings':
      case 'navigate':
        this.intent(r)
        return true
      case 'setupTasks':
        await this.confirm(
          r.kind === 'import'
            ? '检查本机其他项目，将缺少的日记及计划任务导入我的空间。新增任务默认停用。'
            : '在我的空间创建缺少的' +
                { all: '日记和周期计划', weekly: '周计划', monthly: '月计划', yearly: '年度计划' }[
                  r.kind
                ] +
                '任务。新增任务默认停用。',
        )
        this.intent(r)
        return true
      case 'taskRun':
      case 'taskCancel':
      case 'taskDelete': {
        if (!tasks) break
        const list = await tasks.list(workspacePath)
        const item =
          list.success &&
          list.tasks.find((t) =>
            r.op === 'taskCancel' ? t.latestRun?.id === r.id : t.definition.id === r.id,
          )
        if (!item || !this.active()) break
        const d = item.definition
        if (r.op === 'taskDelete' && d.revision !== r.revision)
          throw new ProjectProblem('任务已变更，请刷新')
        const action =
          r.op === 'taskDelete'
            ? '删除任务（共享任务会产生 Git 删除变更）'
            : r.op === 'taskRun'
              ? '启动任务，将调用本机 Agent 并按任务配置写入文件'
              : '取消正在执行的任务'
        await this.confirm(action + '\n' + d.title + '\n' + d.id)
        const result =
          r.op === 'taskDelete'
            ? await tasks.delete({ workspacePath, taskId: r.id, expectedRevision: r.revision })
            : r.op === 'taskCancel'
              ? await tasks.cancelRun({ workspacePath, runId: r.id })
              : await tasks.runNow({ workspacePath, taskId: r.id })
        if (!result.success) throw new ProjectProblem('任务操作失败，请打开任务核查配置和授权')
        return { success: true }
      }
      case 'reportGenerate':
      case 'reportStop':
        if (!reports) break
        if (r.op === 'reportStop') {
          await this.confirm('停止当前科技日报生成任务。')
          return reports.stop({ workspacePath })
        }
        await this.confirm(
          '使用已配置的服务生成今天的科技日报。' +
            (r.overwrite ? '将覆盖今天的日报文件，包含手动修改。' : ''),
        )
        return reports.generate({ workspacePath, overwrite: r.overwrite })
      case 'recommend':
        if (!diet) break
        await this.confirm('调用已配置的模型，重新生成今天的时令饮食推荐。')
        return diet.recommend({ workspacePath, refresh: true })
      case 'task':
      case 'tasks': {
        if (!tasks) break
        const result = await tasks.list(workspacePath)
        if (!result.success) throw new ProjectProblem('任务读取失败')
        if (r.op === 'task') {
          if (!result.tasks.some((t) => t.definition.id === r.id)) break
          this.intent(r)
          return true
        }
        // No instructions, resources, conversation identifiers or execution payloads.
        return {
          success: true,
          tasks: result.tasks.map(({ definition: d, activation: a, latestRun: l }) => ({
            definition: {
              id: d.id,
              title: d.title,
              schedule: d.schedule,
              source: d.source,
              revision: d.revision,
              updatedAt: d.updatedAt,
              outputPolicy: {
                directory: d.outputPolicy.directory,
                fileNameTemplate: d.outputPolicy.fileNameTemplate,
              },
              executionDigest: d.executionDigest,
            },
            activation: {
              enabled: a.enabled,
              nextRunAt: a.nextRunAt,
              confirmedExecutionDigest: a.confirmedExecutionDigest,
            },
            latestRun: l && {
              id: l.id,
              createdAt: l.createdAt,
              status: l.status,
              trigger: l.trigger,
              scheduledFor: l.scheduledFor,
              artifact: l.artifact && { relativePath: l.artifact.relativePath },
            },
          })),
        }
      }
      case 'drafts':
        if (!tasks) break
        for (const path of r.paths) {
          if (!path.startsWith(this.cfg.directory + '/')) throw new ProjectProblem('日记路径不可用')
          await docs.target(path)
        }
        return {
          drafts: (await tasks.readDrafts(workspacePath, r.paths)).drafts.map(
            ({ relativePath, markdown }) => ({ relativePath, markdown }),
          ),
        }
      case 'reportMonth': {
        if (!reports) break
        const result = await reports.listMonth({ workspacePath, month: r.month })
        return {
          ...result,
          days: Object.fromEntries(
            Object.keys(result.days).map((date) => [date, '/space/' + techDailyReportPath(date)]),
          ),
        }
      }
      case 'reportRun':
        if (reports) return reports.getRun({ workspacePath, day: r.day })
        break
      case 'reportStatus':
        if (reports) {
          const { provider, providers, ready, nextAuto, autoOff, callsToday, dailyCallLimit } =
            await reports.getStatus({ workspacePath })
          return { provider, providers, ready, nextAuto, autoOff, callsToday, dailyCallLimit }
        }
        break
      case 'meals': {
        if (!this.runtime.diaryDietExtractor) break
        for (const item of r.diaries) {
          if (!item.path.startsWith(this.cfg.directory + '/'))
            throw new ProjectProblem('日记路径不可用')
          await docs.target(item.path)
        }
        return this.runtime.diaryDietExtractor.readCached({
          workspacePath,
          diaries: r.diaries,
          retry: false,
        })
      }
      case 'diet':
        if (diet) return diet.getToday({ workspacePath })
        break
      case 'purchases':
        if (food) return food.list(workspacePath)
        break
      case 'purchaseFile':
        if (food) {
          await food.ensureFile(workspacePath)
          return true
        }
        break
      case 'purchaseAdd':
        if (food) return food.add(workspacePath, r.values)
        break
      case 'purchaseUpdate':
        if (food) return food.update(workspacePath, r.id, r.patch)
        break
      case 'purchaseRemove':
        if (food) {
          await food.remove(workspacePath, r.id)
          return true
        }
        break
    }
    throw new ProjectProblem('该服务暂不可用')
  }
}
