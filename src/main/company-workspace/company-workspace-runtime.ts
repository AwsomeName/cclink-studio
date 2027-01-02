import { platformReviewLabel } from '../../shared/article-publishing/submission'
import { companyLinkedWorkspaceSchema } from '../../shared/company-workspace/company-workspace-schema'
import type { CompanyPublishingSource } from '../../shared/company-workspace/company-workspace-types'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import {
  TrustedIpcRegistrationScope,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { companyWorkspaceIpcEvents } from '../../shared/company-workspace/company-workspace'
import { registerCompanyWorkspaceIpc } from './company-workspace-ipc'
import { CompanyWorkspaceError, CompanyWorkspaceService } from './company-workspace-service'

export function createCompanyWorkspaceRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let registration: TrustedIpcRegistrationScope | null = null
  return {
    name: 'company-workspace',
    start: () => {
      const trusted = runtime.trustedRendererGuard
      if (!trusted) return
      registration = new TrustedIpcRegistrationScope()
      const guard: TrustedRendererGuard = {
        assert: (event) => trusted.assert(event),
        isTrusted: (event) => trusted.isTrusted(event),
        ipcRegistrations: registration,
      }
      try {
        runtime.companyWorkspaceService = new CompanyWorkspaceService({
          workspace: async (path, id) => {
            if (!runtime.workspaceStateService) throw Error('工作空间服务不可用')
            await runtime.workspaceStateService.verifyLocalIdentity(path, id)
          },
          finance: (target, month) =>
            runtime.companyAccountsService?.getSnapshotForWorkspace(target.workspacePath, month) ??
            null,
          conversations: async (target) => {
            const identity = await runtime.localIdentityService?.ensureIdentity()
            const snapshot = await runtime.workspaceStateService?.getSnapshot(
              target.workspacePath,
              identity ? `local:${identity.localId}` : null,
            )
            const section = snapshot?.sections.agentConversations as
              | {
                  conversations?: Record<
                    string,
                    { id?: string; title?: string; archivedAt?: number }
                  >
                }
              | undefined
            return Object.entries(section?.conversations ?? {})
              .filter(([, item]) => !item.archivedAt)
              .slice(0, 500)
              .map(([id, item]) => ({
                id,
                title: String(item.title ?? '未命名会话').slice(0, 128),
              }))
          },
          publications: (target) => {
            const result = runtime.webAffairService?.getProjectSnapshot(target.workspaceId)
            if (!result?.success) return null
            return result.data.affairs.flatMap<CompanyPublishingSource>((affair) => {
              if (affair.phoneDelivery) {
                const next = affair.flow.nodes.find((node) => node.status !== 'completed')
                return [
                  {
                    id: affair.id,
                    title: affair.title,
                    status: affair.status,
                    updatedAt: affair.updatedAt,
                    accountId: affair.accountIds[0],
                    phoneDelivery: {
                      serial: affair.phoneDelivery.serial,
                      markdownPath: affair.materials[0].path,
                      stage: next?.title ?? '已登记人工凭据 · 未核验',
                    },
                  },
                ]
              }
              const article = affair.articlePublishing
              if (!article) return []
              return [
                {
                  id: affair.id,
                  title: affair.title,
                  status: article.publication.status,
                  accountId: article.accountId,
                  execution: article.execution.status,
                  reviewLabel: platformReviewLabel(article),
                  adapterId: article.adapterId,
                  updatedAt: affair.updatedAt,
                  url: article.publication.url,
                  observedAt: article.publication.observedAt,
                },
              ]
            })
          },
          changed: (workspaceId, revision) => {
            if (!runtime.mainWindow?.isDestroyed())
              runtime.mainWindow?.webContents.send(companyWorkspaceIpcEvents.changed, {
                workspaceId,
                revision,
              })
          },
        })
      } catch {
        runtime.companyWorkspaceService = null
      }
      registerCompanyWorkspaceIpc(
        () => runtime.companyWorkspaceService,
        guard,
        async (event, input) => {
          if (!runtime.fileService?.canActivateWorkspace(event.sender.id, input.workspaceRef.path))
            throw new CompanyWorkspaceError(
              'WORKSPACE_DENIED',
              '请从工作空间选择器打开已授权的本地目录',
            )
          if ('kind' in input && input.kind === 'workspace' && 'target' in input) {
            const link = companyLinkedWorkspaceSchema.parse(JSON.parse(String(input.target)))
            if (!runtime.fileService?.canActivateWorkspace(event.sender.id, link.workspacePath))
              throw new CompanyWorkspaceError('WORKSPACE_DENIED', '请先通过目录选择器选择关联工程')
          }
          const workspacePath = await realpath(input.workspaceRef.path)
          const metadata = await lstat(join(workspacePath, '.cclink-studio')).catch((error) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw error
          })
          if (metadata?.isSymbolicLink())
            throw new CompanyWorkspaceError('WORKSPACE_DENIED', '公司资料目录不能是符号链接')
          // Restored tabs and direct domain calls must enforce the same protection as the anchor.
          // Keep ordinary file access available; only the missing company's domain is unavailable.
          const company = runtime.workspaceStateService?.getFixedSpaces().company
          if (company?.workspacePath === workspacePath) {
            try {
              await runtime.workspaceStateService!.resolveFixedSpace('company')
            } catch (error) {
              throw new CompanyWorkspaceError(
                'IO_ERROR',
                error instanceof Error ? error.message : '原公司资料不可用，请恢复原目录',
              )
            }
          }
          const workspaceId = await runtime.workspaceStateService?.getLocalProjectId(workspacePath)
          if (!workspaceId)
            throw new CompanyWorkspaceError(
              'WORKSPACE_DENIED',
              '公司视图需要一个有稳定身份的本地工作空间',
            )
          return { workspacePath, workspaceId }
        },
      )
    },
    stop: async () => {
      registration?.dispose()
      registration = null
      await runtime.companyWorkspaceService?.dispose()
      runtime.companyWorkspaceService = null
    },
  }
}
