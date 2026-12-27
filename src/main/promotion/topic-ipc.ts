import type { BrowserWindow } from 'electron'
import { z } from 'zod'
import { bindIpcParser } from '../../shared/ipc/contract'
import { absolutePathSchema } from '../../shared/ipc/input-schema'
import {
  promotionTopicsIpcEvents,
  promotionTopicsIpc,
  topicCommand,
  type TopicResult,
} from '../../shared/promotion-topics'
import type { FileService } from '../fs/file-service'
import { GitExecutor } from '../git-backup/git-executor'
import {
  captureForegroundWorkspace,
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { TopicService } from './topic-service'

const promotionTopicsIpcContracts = {
  command: bindIpcParser(
    promotionTopicsIpc.command,
    (args) => z.tuple([absolutePathSchema, topicCommand]).parse(args),
    (): TopicResult => ({
      ok: false,
      code: 'invalid',
      message: '选题参数无效，请检查日期、平台和标题。',
    }),
  ),
}

export function registerPromotionTopics(
  workspaces: WorkspaceStateService,
  scheduler: ScheduledTaskService,
  files: FileService,
  guard: TrustedRendererGuard,
  window: BrowserWindow,
  owner: string | null,
) {
  const active = () => workspaces.getActiveLocalWorkspace().workspacePath
  const service = new TopicService(
    workspaces,
    scheduler,
    files,
    new GitExecutor({ isolatedConfig: true, timeoutMs: 4000 }),
    (root) => {
      if (!window.isDestroyed() && root === active())
        window.webContents.send(promotionTopicsIpcEvents.changed, root)
    },
  )
  registerTrustedIpcContract(
    promotionTopicsIpcContracts.command,
    guard,
    async (event, root, cmd): Promise<TopicResult> => {
      const current = captureForegroundWorkspace(guard, event)
      try {
        const data = await service.command(root, cmd, () => {
          if (!current() || root !== active()) throw Error('项目已切换，请重试。')
        })
        return { ok: true, data }
      } catch (error) {
        return {
          ok: false,
          code: 'unavailable',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    },
  )
  const restore = (root: string | null) => {
    if (root)
      void service.restore(root).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          console.warn('[选题与排期] 恢复调度失败', error)
      })
  }
  const unsubscribe = workspaces.onActiveWorkspaceChanged(() => restore(active()))
  guard.ipcRegistrations?.onDispose(() => {
    unsubscribe()
    service.dispose()
  })
  for (const item of workspaces.listLocalWorkspaces(owner)) restore(item.workspacePath)
}
