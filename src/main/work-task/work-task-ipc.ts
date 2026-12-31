import { listShortWork } from './project-catalog'
import { savedSteps } from '../../shared/cad/speaker-fit'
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

export function notifyWorkTask(window: Electron.BrowserWindow | null, root: string) {
  if (window && !window.isDestroyed()) window.webContents.send(workTaskIpcEvents.changed, root)
}

export function registerWorkTaskIpc(options: {
  service: WorkTaskService
  fileService: FileService
  git: () => GitWorkspaceService | null
  binding: WorkTaskAgentBinding
  publishing: PublishingTaskFollower
  guard: TrustedRendererGuard
  inWorkspace: <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes?: boolean,
  ) => Promise<WorkTaskResult<T>>
  reconcile: (path: string, root: string) => Promise<WorkTaskSnapshotDto>
}) {
  const { service, fileService, guard, binding, inWorkspace, reconcile } = options
  // Historical work can only be viewed. A restored old window must not change
  // the linked publication or its draft-only authorization.
  const editable = async (path: string, root: string) => {
    const current = await service.read(path, root)
    const mode = current.document?.properties.mode
    if (mode && mode !== 'part-edit' && mode !== 'board-check') throw Error('历史工作仅供查看')
    return current
  }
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
      async (root) => binding.getSession(await service.read(input.path, root)),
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
  registerTrustedIpcContract(workTaskIpcContracts.bindAffair, guard, (event, _input) =>
    inWorkspace(
      event,
      async (): Promise<null> => {
        throw Error('历史发布工作仅供查看')
      },
      false,
    ),
  )
  registerTrustedIpcContract(workTaskIpcContracts.create, guard, (event, input) =>
    inWorkspace(event, (root) => service.create({ root, ...input })),
  )
  registerTrustedIpcContract(workTaskIpcContracts.updateGoal, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      await editable(input.path, root)
      return service.updateGoal(input.path, root, input.expectedHash, input.goal)
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.updateProperties, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      await editable(input.path, root)
      return service.updateProperties(input.path, root, input.expectedHash, input.patch)
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.transition, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      // 放弃: close writes and stop the running Agent before the status is written.
      const id = (await editable(input.path, root)).document?.properties.id
      if (id && input.to === 'dropped') binding.stopTask(root, input.path, id)
      return service.transition(input.path, root, input.to, input.reason)
    }),
  )
  registerTrustedIpcContract(workTaskIpcContracts.complete, guard, (event, input) =>
    inWorkspace(event, async (root) => {
      const current = await editable(input.path, root)
      const properties = current.document?.properties
      if (!properties) throw new Error(current.error?.message ?? '任务文件格式有误')
      // While the Agent still runs, confirming would commit a half-finished change.
      if (properties.custom) throw Error('旧版自定义工作仅供查看')
      if (properties.status !== 'waiting')
        throw new Error('只有「等你确认」的任务才能完成。请等待 Agent 结束修改')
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
      const done = await service.transition(
        input.path,
        root,
        'done',
        input.note ? `你确认完成 · ${input.note}` : '你确认完成',
      )
      const commitMessage =
        `${properties.title}\n\n能力「${WORK_TASK_MODE_LABEL[properties.mode]}」的任务已完成。\n\n` +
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
}
