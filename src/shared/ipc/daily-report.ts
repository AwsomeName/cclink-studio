import { defineIpcCall } from './contract'
import type { DailyCommand, DailyRows, DailyUpdate } from '../daily-report'
export const dailyReportIpcEvents = { changed: 'dailyReport:changed' } as const
export const dailyReportIpc = {
  command: defineIpcCall<[DailyCommand], DailyRows>('dailyReport:command'),
} as const
export interface DailyReportApi {
  onDailyReportChanged(callback: (row: DailyUpdate) => void): () => void
  command(input: DailyCommand): Promise<DailyRows>
}
