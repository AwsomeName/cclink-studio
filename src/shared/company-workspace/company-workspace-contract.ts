import { dashboardTarget, dashboardCreate, dashboardUpdate } from './company-dashboard'
import { z } from 'zod'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from '../ipc/contract'
import { companyWorkspaceIpc } from './company-workspace'
import {
  companyWorkspaceScopeSchema,
  companyConfigureSchema,
  companyCreateBusinessSchema,
  companyUpdateBusinessSchema,
  companyLinkSchema,
  companyUnlinkSchema,
  companyCreateCaseSchema,
  companyUpdateCaseSchema,
  companyCreateDecisionSchema,
  companyUpdateDecisionSchema,
} from './company-workspace-schema'
import type { CompanyWorkspaceResult } from './company-workspace-types'
function bind<T, R>(
  definition: IpcInvokeDefinition<[T], CompanyWorkspaceResult<R>>,
  schema: z.ZodType<T>,
) {
  return bindIpcParser(
    definition,
    (args) => {
      if (args.length !== 1) throw new Error('公司请求只接受一个参数')
      return ipcArgs(schema.parse(args[0]))
    },
    (): CompanyWorkspaceResult<R> => ({
      success: false,
      error: { code: 'INVALID_INPUT', message: '公司请求参数无效' },
    }),
  )
}
export const companyWorkspaceIpcContracts = {
  listDashboards: bind(companyWorkspaceIpc.listDashboards, companyWorkspaceScopeSchema),
  createDashboard: bind(companyWorkspaceIpc.createDashboard, dashboardCreate),
  updateDashboard: bind(companyWorkspaceIpc.updateDashboard, dashboardUpdate),
  deleteDashboard: bind(companyWorkspaceIpc.deleteDashboard, dashboardTarget),
  probeDashboard: bind(companyWorkspaceIpc.probeDashboard, dashboardTarget),
  getSnapshot: bind(companyWorkspaceIpc.getSnapshot, companyWorkspaceScopeSchema),
  configure: bind(companyWorkspaceIpc.configure, companyConfigureSchema),
  createBusiness: bind(companyWorkspaceIpc.createBusiness, companyCreateBusinessSchema),
  updateBusiness: bind(companyWorkspaceIpc.updateBusiness, companyUpdateBusinessSchema),
  linkResource: bind(companyWorkspaceIpc.linkResource, companyLinkSchema),
  unlinkResource: bind(companyWorkspaceIpc.unlinkResource, companyUnlinkSchema),
  createCase: bind(companyWorkspaceIpc.createCase, companyCreateCaseSchema),
  updateCase: bind(companyWorkspaceIpc.updateCase, companyUpdateCaseSchema),
  createDecision: bind(companyWorkspaceIpc.createDecision, companyCreateDecisionSchema),
  updateDecision: bind(companyWorkspaceIpc.updateDecision, companyUpdateDecisionSchema),
} as const
export type { CompanyWorkspaceApiContract } from './company-workspace'
