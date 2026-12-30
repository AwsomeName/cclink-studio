import { ipcRenderer } from 'electron'
import {
  dailyReportIpc,
  dailyReportIpcEvents,
  type DailyReportApi,
} from '../shared/ipc/daily-report'
import { dailyUpdate } from '../shared/daily-report-update'
import { invokeIpcContract } from './ipc-contract-client'
export const dailyReportApi: DailyReportApi = {
  onDailyReportChanged: (callback) => {
    const listener = (_event: unknown, input: unknown) => {
      const row = dailyUpdate.safeParse(input)
      if (row.success) callback(row.data)
    }
    ipcRenderer.on(dailyReportIpcEvents.changed, listener)
    return () => {
      ipcRenderer.removeListener(dailyReportIpcEvents.changed, listener)
    }
  },
  command: (input) => invokeIpcContract(dailyReportIpc.command, input),
}
