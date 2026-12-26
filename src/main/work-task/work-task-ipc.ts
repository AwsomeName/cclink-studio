import { listShortWork, projectCatalog } from './project-catalog'
import type { PeriodScheduler } from './project-period'
import { ProjectAffairHarness } from './project-affair-harness'
import type { GenerateAffair } from './project-research'
import { reviewChat } from './review-chat'
import { savedSteps } from '../../shared/cad/speaker-fit'
import { designStep } from './step-design'
import { workTaskIpcContracts } from '../../shared/ipc/work-task-contract'
import {
  workTaskIpcEvents,
  type WorkTaskResult,
  type WorkTaskSnapshotDto,
} from '../../shared/ipc/work-task'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cadScriptRevision } from '../../shared/cad/cad-script'
import { WORK_TASK_MODE_LABEL, type WorkTaskDocument } from '../../shared/work-task/work-task-file'
import type { FileService } from '../fs/file-service'
import type { GitWorkspaceService } from '../git/git-workspace-service'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { PublishingTaskFollower } from './publishing-task-follower'
import type { WorkTaskService } from './work-task-service'
import type { WorkTaskAgentBinding } from './work-task-agent-binding'
import type { LongtermTaskService } from './longterm-task-service'

async function run<T>(operation: () => Promise<T>): Promise<WorkTaskResult<T>> {
  try {
    return { success: true, data: await operation() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '短工作操作失败' }
  }
}

/** The part's current revision.json must be a valid solid measured by the kernel. */
export async function assertPartVerified(
  root: string,
  resources: WorkTaskDocument['properties']['resources'],
): Promise<void> {
  const part = resources.find((item) => item.access === 'write')
  if (!part) throw new Error('零件修改没有可写的零件目录')
  const text = await readFile(join(root, ...part.path.split('/'), 'revision.json'), 'utf8').catch(
    () => null,
  )
  let parsed: ReturnType<typeof cadScriptRevision.safeParse> | null = null
  try {
    parsed = text ? cadScriptRevision.safeParse(JSON.parse(text)) : null
  } catch {
    parsed = null
  }
  const measurements = parsed?.success ? parsed.data.measurements : null
  if (!measurements?.valid || measurements.solidCount < 1)
    throw new Error('零件的新外形没有通过核验（实体无效或尚未生成），不能提交')
}

export function registerWorkTaskIpc(options: {
  migrate?: (root: string, id: string, revision: number) => Promise<string>
  scheduler?: PeriodScheduler
  generateAffair?: GenerateAffair
  receiptDir?: string
  generateReview?: (prompt: string, signal: AbortSignal) => Promise<string>
  service: WorkTaskService
  fileService: FileService
  git: () => GitWorkspaceService | null
  binding: WorkTaskAgentBinding
  publishing: PublishingTaskFollower
  longterm: LongtermTaskService
  getMainWindow: () => Electron.BrowserWindow | null
  guard: TrustedRendererGuard
}): () => Promise<void> {
  let stopped = false
  const { service, fileService, guard, binding } = options
  const notify = (root: string): void => {
    if (stopped) return
    const window = options.getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send(workTaskIpcEvents.changed, root)
  }
  const affairs =
    options.generateAffair && options.receiptDir
      ? new ProjectAffairHarness(
          service.affairs,
          options.receiptDir,
          options.generateAffair,
          notify,
          options.scheduler,
        )
      : null
  const { longterm } = options
  const reconcile = async (path: string, root: string) => {
    const snapshot = await service.read(path, root)
    return snapshot.document?.properties.mode === 'publishing'
      ? options.publishing.reconcile(snapshot, root)
      : binding.reconcile(snapshot, root)
  }
  const inWorkspace = <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes = true,
  ): Promise<WorkTaskResult<T>> =>
    run(() =>
      fileService.withAccess({ rendererId: event.sender.id }, async () => {
        if (stopped) throw Error('工作服务已停止')
        const root = fileService.getCurrentAccessRoot()
        if (!root) throw new Error('短工作必须属于当前本地项目')
        try {
          // Pin the authorized root across every await. Browsing another
          // registered project's tree must never authorize its task bindings.
          return await binding.withRoot(root, () => operation(root))
        } finally {
          if (changes) notify(root)
        }
      }),
    )

  registerTrustedIpcContract(workTaskIpcContracts.migrateProjectAffair, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      if (root !== input.root || !options.migrate) throw Error('请在交办原项目中迁移')
      const path = await service.affairs.write(root, async () => {
        const fail = (message: string) => {
          throw Error(message)
        }
        const rows = await projectCatalog(
          fileService,
          root,
          await service.affairs.list(root),
          (paths) => service.list(root, fail, paths),
          longterm,
          fail,
        )
        const duplicate = rows.find((r) => r.id === input.id)
        if (duplicate) throw Error('项目中已有此编号，请刷新并核对原件')
        return options.migrate!(root, input.id, input.revision)
      })
      return service.affairs.read(root, path)
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.listProjectAffairs, guard, async (event) => {
    const warnings = new Set<string>()
    const warn = (message: string) => {
      warnings.add(message)
    }
    const result = await inWorkspace(
      event,
      async (root) => {
        const native = await (affairs ? affairs.list(root) : service.affairs.list(root))
        try {
          return await projectCatalog(
            fileService,
            root,
            native,
            (paths) => listShortWork(service, root, reconcile, warn, paths),
            longterm,
            warn,
          )
        } catch (e) {
          warn(e instanceof Error ? e.message : '工作文件读取失败')
          return native
        }
      },
      false,
    )
    return warnings.size ? { ...result, warning: [...warnings].join('，') } : result
  })
  registerTrustedIpcContract(workTaskIpcContracts.readProjectAffair, guard, (event, input) =>
    inWorkspace(
      event,
      (root) => (affairs ? affairs.read(root, input.path) : service.affairs.read(root, input.path)),
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.advanceProjectAffair, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      if (!affairs) throw Error('交办运行服务未就绪')
      await affairs.command(root, input)
      return null
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.createProjectAffair, guard, (event, input) =>
    inWorkspace(event, (root) => service.affairs.create(root, input)),
  )
  registerTrustedIpcContract(workTaskIpcContracts.saveProjectPlan, guard, (event, input) =>
    inWorkspace(event, (root) => service.affairs.save(root, input)),
  )
  const pendingReviews = new Set<AbortController>()
  registerTrustedIpcContract(workTaskIpcContracts.review, guard, (event, input) =>
    inWorkspace(event, (root) => service.review(root, input)),
  )
  registerTrustedIpcContract(workTaskIpcContracts.reviewChat, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => {
        if (input.root !== root) throw Error('工作空间已切换')
        const generate = options.generateReview
        if (!generate) throw Error('AI 未就绪')
        if (pendingReviews.size >= 3) throw Error('请等待当前对话完成')
        const controller = new AbortController()
        const stop = () => controller.abort()
        pendingReviews.add(controller)
        event.sender.once('destroyed', stop)
        try {
          return await reviewChat(input, (prompt) => generate(prompt, controller.signal))
        } finally {
          event.sender.removeListener('destroyed', stop)
          pendingReviews.delete(controller)
        }
      },
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.designStep, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => {
        const controller = new AbortController()
        const cancel = () => controller.abort()
        event.sender.once('destroyed', cancel)
        try {
          return await designStep(fileService, service, root, input, controller.signal)
        } finally {
          event.sender.removeListener('destroyed', cancel)
        }
      },
      ['import', 'export', 'trial', 'bench', 'saveVersion', 'formSave'].includes(input.kind),
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.list, guard, async (event) => {
    let warning: string | undefined
    const result = await inWorkspace(
      event,
      (root) =>
        listShortWork(service, root, reconcile, (message) => {
          warning = message
        }),
      false,
    )
    return warning ? { ...result, warning } : result
  })
  registerTrustedIpcContract(workTaskIpcContracts.read, guard, (event, input) =>
    inWorkspace(
      event,
      async (root): Promise<WorkTaskSnapshotDto> => {
        const snapshot = await reconcile(input.path, root)
        const document = snapshot.document
        if (document?.properties.status !== 'done') return snapshot
        const git = options.git()
        const receipt = await git?.verifyWorkCommit({
          workspacePath: root,
          taskId: document.properties.id,
          taskHash: snapshot.hash,
          paths: service.writablePaths(snapshot, root),
        })
        const failed = document.records
          .at(-1)
          ?.text.match(/^\d{4}-\d\d-\d\d \d\d:\d\d 未提交到 Git：(.*)$/)
        return {
          ...snapshot,
          git:
            receipt?.state === 'committed' || receipt?.state === 'not-repository'
              ? receipt
              : failed
                ? { state: 'failed', message: failed[1] }
                : (receipt ?? { state: 'unverified', message: 'Git 服务不可用，提交待核对' }),
        }
      },
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.getSession, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => binding.getSession(await service.sessionTarget(input.path, root)),
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.bindSession, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => {
        await binding.bindSession(
          await service.sessionTarget(input.path, root),
          root,
          input.conversationId,
        )
        return null
      },
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.listLongterm, guard, async (event) => {
    let warning: string | undefined
    const result = await inWorkspace(
      event,
      async (root) => {
        // Catch up on runs that finished while no change was observed (e.g. before a restart).
        void longterm.reconcile(root)
        return longterm.list(root, (message) => {
          warning = message
        })
      },
      false,
    )
    return warning ? { ...result, warning } : result
  })
  registerTrustedIpcContract(workTaskIpcContracts.readLongterm, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => {
        // A project entry can open this file without mounting the longterm sidebar.
        await longterm.reconcile(root)
        return longterm.read(input.path, root)
      },
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.createLongterm, guard, (event, input) =>
    inWorkspace(event, (root) => longterm.create({ root, ...input })),
  )
  registerTrustedIpcContract(workTaskIpcContracts.updateLongterm, guard, (event, input) =>
    inWorkspace(event, (root) => longterm.update({ root, ...input })),
  )
  registerTrustedIpcContract(workTaskIpcContracts.getAffair, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => options.publishing.getAffair(await service.read(input.path, root), root),
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.partBaseline, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => binding.readBaseline(await service.read(input.path, root)),
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.bindAffair, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      await options.publishing.bindAffair(
        await service.read(input.path, root),
        root,
        input.affairId,
      )
      return null
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.create, guard, (event, input) =>
    inWorkspace(event, (root) => service.create({ root, ...input })),
  )
  registerTrustedIpcContract(workTaskIpcContracts.updateGoal, guard, (event, input) =>
    inWorkspace(event, (root) =>
      service.updateGoal(input.path, root, input.expectedHash, input.goal),
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.updateProperties, guard, (event, input) =>
    inWorkspace(event, (root) =>
      service.updateProperties(input.path, root, input.expectedHash, input.patch),
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.transition, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      // 放弃: close writes and stop the running Agent before the status is written.
      const id = (await service.read(input.path, root)).document?.properties.id
      if (id && input.to === 'dropped') binding.stopTask(root, input.path, id)
      return service.transition(input.path, root, input.to, input.reason)
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.complete, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      const current = await service.read(input.path, root)
      const properties = current.document?.properties
      if (!properties) throw new Error(current.error?.message ?? '任务文件格式有误')
      // While the Agent still runs, confirming would commit a half-finished change.
      if (properties.custom ? !input.reviewHash : !!input.reviewHash)
        throw Error('请在对应工作中重新核对成果')
      if (!properties.custom && properties.status !== 'waiting')
        throw new Error('只有「等你确认」的短工作才能完成；Agent 还在修改时请等它结束')
      // 零件修改: only a shape that passed the kernel's check may be committed.
      if (properties.mode === 'part-edit') await assertPartVerified(root, properties.resources)
      if (properties.assembly) {
        const saved = savedSteps(current.document!.records).at(-1)
        if (!saved) throw Error('请先采纳并保存当前零件版本')
        const dir = join(root, properties.resources.find((r) => r.access === 'write')!.path)
        const meta = await fileService.createAuthorizedFileSnapshot(join(dir, 'revision.json'))
        try {
          const rev = cadScriptRevision.parse(JSON.parse(await readFile(meta.snapshotPath, 'utf8')))
          if (rev.id !== saved.revision || rev.outputHash !== saved.hash)
            throw Error('当前版本尚未采纳')
          for (const file of [saved.file, 'model.step']) {
            const snap = await fileService.createAuthorizedFileSnapshot(join(dir, file))
            try {
              if (snap.hash !== saved.hash) throw Error('已保存的 STEP 与工作件不一致')
            } finally {
              await snap.cleanup()
            }
          }
        } finally {
          await meta.cleanup()
        }
      }
      // Record completion first so the commit carries the finished task file.
      const done =
        properties.custom && input.reviewHash
          ? await service.confirmReview(input.path, root, input.reviewHash)
          : await service.transition(
              input.path,
              root,
              'done',
              input.note ? `你确认完成 · ${input.note}` : '你确认完成',
            )
      const commitMessage =
        `${properties.title}\n\n短工作（${WORK_TASK_MODE_LABEL[properties.mode]}）完成。\n\n` +
        `Studio-Work: ${properties.id}`
      const git = options.git()
      const result = git
        ? await git
            .commitPaths({
              workspacePath: root,
              paths: service.writablePaths(done, root),
              message: commitMessage,
            })
            .catch(() => ({
              success: false,
              commit: null,
              message: 'Git 操作异常，请核对仓库历史',
            }))
        : { success: false, commit: null, message: 'Git 服务不可用' }
      const snapshot = result.success
        ? done
        : await service.appendRecord(input.path, root, `未提交到 Git：${result.message}`)
      return { snapshot, commit: result.success ? result.commit : null, commitMessage }
    }),
  )

  // Subscribe only after every handler registered, so registration failures leave no listeners.
  const offClock = affairs
    ? options.scheduler?.registerAffairRunner((run, definition, signal) =>
        binding.withRoot(run.workspaceRef.path, () => affairs.dispatch(run, definition, signal)),
      )
    : undefined
  const offSchedule = options.scheduler?.onChanged(notify)
  const offBinding = binding.onChanged(notify)
  const offLongterm = longterm.onChanged(notify)
  let stopping: Promise<void> | undefined
  return () => {
    if (stopping) return stopping
    stopped = true
    for (const controller of pendingReviews) controller.abort()
    offClock?.()
    offSchedule?.()
    offBinding()
    offLongterm()
    stopping = Promise.all([affairs?.stop(), longterm.stop(), options.publishing.stop()]).then(
      () => {},
    )
    return stopping
  }
}
