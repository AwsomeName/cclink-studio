import { request as http } from 'node:http'
import { request as https } from 'node:https'
import {
  dashboardSchema,
  dashboardUrl,
  isLoopback,
  type Dashboard,
  type DashboardStatus,
} from '../../shared/company-workspace/company-dashboard'

export const DASHBOARD_DDL = `CREATE TABLE IF NOT EXISTS pinned_dashboards(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, primaryUrl TEXT NOT NULL, primaryLabel TEXT NOT NULL,
  fallbackUrl TEXT, fallbackLabel TEXT, webAccountId TEXT, startHint TEXT,
  pinned INTEGER NOT NULL CHECK(pinned IN (0,1)), createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);`

export function readDashboard(row: Record<string, unknown>): Dashboard {
  return dashboardSchema.parse({
    ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)),
    pinned: row.pinned === 1,
  })
}

export async function probeLocalDashboard(value: string): Promise<DashboardStatus> {
  const url = new URL(dashboardUrl.parse(value))
  if (!isLoopback(url)) return 'unchecked'
  // Pin localhost to the loopback interface, even with a modified hosts file.
  const hosts =
    url.hostname === 'localhost'
      ? ['127.0.0.1', '::1']
      : [url.hostname === '[::1]' ? '::1' : url.hostname]
  const request = url.protocol === 'https:' ? https : http
  for (const hostname of hosts) {
    const reachable = await new Promise<boolean>((resolve) => {
      const req = request({
        hostname,
        port: url.port || undefined,
        method: 'HEAD',
        path: url.pathname + url.search,
        headers: { Host: url.host },
        agent: false,
        ...(url.hostname === 'localhost' && url.protocol === 'https:'
          ? { servername: 'localhost' }
          : {}),
      })
      const timeout = setTimeout(() => req.destroy(), 900)
      req.once('response', (response) => {
        resolve(true)
        response.destroy()
      })
      req.once('error', () => resolve(false))
      req.once('close', () => {
        clearTimeout(timeout)
        resolve(false)
      })
      req.end()
    })
    if (reachable) return 'reachable'
  }
  return 'offline'
}
