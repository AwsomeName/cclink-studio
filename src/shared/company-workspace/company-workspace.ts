import type {
  Dashboard,
  DashboardCreate,
  DashboardUpdate,
  DashboardTarget,
  DashboardStatus,
} from './company-dashboard'
import { defineIpcCall } from '../ipc/contract'
import type {
  CompanyWorkspaceResult,
  CompanyWorkspaceSnapshot,
  CompanyWorkspaceScope,
  CompanyConfigureInput,
  CompanyCreateBusinessInput,
  CompanyUpdateBusinessInput,
  CompanyLinkInput,
  CompanyUnlinkInput,
  CompanyCreateCaseInput,
  CompanyUpdateCaseInput,
  CompanyCreateDecisionInput,
  CompanyUpdateDecisionInput,
} from './company-workspace-types'
type Result = CompanyWorkspaceResult<CompanyWorkspaceSnapshot>
export const companyWorkspaceIpc = {
  listDashboards: defineIpcCall<[CompanyWorkspaceScope], CompanyWorkspaceResult<Dashboard[]>>(
    'company-workspace:list-dashboards',
  ),
  createDashboard: defineIpcCall<[DashboardCreate], CompanyWorkspaceResult<Dashboard>>(
    'company-workspace:create-dashboard',
  ),
  updateDashboard: defineIpcCall<[DashboardUpdate], CompanyWorkspaceResult<Dashboard>>(
    'company-workspace:update-dashboard',
  ),
  deleteDashboard: defineIpcCall<[DashboardTarget], CompanyWorkspaceResult<void>>(
    'company-workspace:delete-dashboard',
  ),
  probeDashboard: defineIpcCall<[DashboardTarget], CompanyWorkspaceResult<DashboardStatus>>(
    'company-workspace:probe-dashboard',
  ),
  getSnapshot: defineIpcCall<[CompanyWorkspaceScope], Result>('company-workspace:get-snapshot'),
  configure: defineIpcCall<[CompanyConfigureInput], Result>('company-workspace:configure'),
  createBusiness: defineIpcCall<[CompanyCreateBusinessInput], Result>(
    'company-workspace:create-business',
  ),
  updateBusiness: defineIpcCall<[CompanyUpdateBusinessInput], Result>(
    'company-workspace:update-business',
  ),
  linkResource: defineIpcCall<[CompanyLinkInput], Result>('company-workspace:link-resource'),
  unlinkResource: defineIpcCall<[CompanyUnlinkInput], Result>('company-workspace:unlink-resource'),
  createCase: defineIpcCall<[CompanyCreateCaseInput], Result>('company-workspace:create-case'),
  updateCase: defineIpcCall<[CompanyUpdateCaseInput], Result>('company-workspace:update-case'),
  createDecision: defineIpcCall<[CompanyCreateDecisionInput], Result>(
    'company-workspace:create-decision',
  ),
  updateDecision: defineIpcCall<[CompanyUpdateDecisionInput], Result>(
    'company-workspace:update-decision',
  ),
} as const
export const companyWorkspaceIpcEvents = { changed: 'company-workspace:changed' } as const
export interface CompanyWorkspaceApiContract {
  listDashboards(input: CompanyWorkspaceScope): Promise<CompanyWorkspaceResult<Dashboard[]>>
  createDashboard(input: DashboardCreate): Promise<CompanyWorkspaceResult<Dashboard>>
  updateDashboard(input: DashboardUpdate): Promise<CompanyWorkspaceResult<Dashboard>>
  deleteDashboard(input: DashboardTarget): Promise<CompanyWorkspaceResult<void>>
  probeDashboard(input: DashboardTarget): Promise<CompanyWorkspaceResult<DashboardStatus>>
  getSnapshot(input: CompanyWorkspaceScope): Promise<Result>
  configure(input: CompanyConfigureInput): Promise<Result>
  createBusiness(input: CompanyCreateBusinessInput): Promise<Result>
  updateBusiness(input: CompanyUpdateBusinessInput): Promise<Result>
  linkResource(input: CompanyLinkInput): Promise<Result>
  unlinkResource(input: CompanyUnlinkInput): Promise<Result>
  createCase(input: CompanyCreateCaseInput): Promise<Result>
  updateCase(input: CompanyUpdateCaseInput): Promise<Result>
  createDecision(input: CompanyCreateDecisionInput): Promise<Result>
  updateDecision(input: CompanyUpdateDecisionInput): Promise<Result>
  onChanged(callback: (input: { workspaceId: string; revision: number }) => void): () => void
}
