import { defineIpcCall } from './contract'
import type { DailyCommand, DailyRow } from '../daily-report'
export const dailyReportIpcEvents = { changed: 'dailyReport:changed' } as const
export const dailyReportIpc = {
  command: defineIpcCall<[DailyCommand], DailyRow[]>('dailyReport:command'),
} as const
export interface DailyReportApi {
  onDailyReportChanged(callback: () => void): () => void
  command(input: DailyCommand): Promise<DailyRow[]>
}
