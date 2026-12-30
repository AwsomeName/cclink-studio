import { z } from 'zod'
import { companyWorkspaceScopeSchema } from './company-workspace-schema'

const line = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((value) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value), '请使用单行文本，不能包含控制字符')
    .transform((value) => value.trim())
    .pipe(z.string().min(1))

export const dashboardUrl = line(2048).refine((value) => {
  try {
    const url = new URL(value)
    return /^https?:\/\//i.test(value) && !url.username && !url.password
  } catch {
    return false
  }
}, '请填写不含用户名和密码的 HTTP 或 HTTPS 地址')

export const dashboardFields = z
  .object({
    name: line(128),
    primaryUrl: dashboardUrl,
    primaryLabel: line(32),
    fallbackUrl: dashboardUrl.optional(),
    fallbackLabel: line(32).optional(),
    webAccountId: line(200).optional(),
    startHint: line(512).optional(),
    pinned: z.boolean(),
  })
  .strict()
export const dashboardSchema = dashboardFields.extend({
  id: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export const dashboardTarget = companyWorkspaceScopeSchema.extend({ id: z.string().uuid() })
export const dashboardCreate = companyWorkspaceScopeSchema.extend({ fields: dashboardFields })
export const dashboardUpdate = dashboardTarget.extend({ fields: dashboardFields })
export type Dashboard = z.infer<typeof dashboardSchema>
export type DashboardFields = z.infer<typeof dashboardFields>
export type DashboardTarget = z.infer<typeof dashboardTarget>
export type DashboardCreate = z.infer<typeof dashboardCreate>
export type DashboardUpdate = z.infer<typeof dashboardUpdate>
export type DashboardStatus = 'reachable' | 'offline' | 'unchecked'
export type DashboardRef = { id: string; mode: 'primary' | 'fallback' | 'other' }

export function isLoopback(url: URL): boolean {
  // WHATWG URL canonicalizes IPv4 literals before this check.
  return (
    url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(\.\d+){3}$/.test(url.hostname)
  )
}
