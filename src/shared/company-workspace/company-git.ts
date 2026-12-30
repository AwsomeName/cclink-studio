import { z } from 'zod'
export const companyGitPolicy = z
  .object({
    workspace: z.boolean(),
    accounts: z.boolean(),
    operations: z.boolean(),
  })
  .strict()
export type CompanyGitPolicy = z.infer<typeof companyGitPolicy>
export const ignoreCompanyData: CompanyGitPolicy = {
  workspace: true,
  accounts: true,
  operations: true,
}
export interface CompanyGitStatus {
  managed: boolean
  ignored: CompanyGitPolicy
  tracked: boolean
  projectSyncEnabled?: boolean
  conflicts?: string[]
}
