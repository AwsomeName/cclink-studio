import { ipcRenderer } from 'electron'
import { dailyReportIpc, dailyReportIpcEvents } from '../shared/ipc/daily-report'
import type { DailyCommand } from '../shared/daily-report'
import { invokeIpcContract } from './ipc-contract-client'
export const dailyReportApi = {
  onDailyReportChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on(dailyReportIpcEvents.changed, listener)
    return () => {
      ipcRenderer.removeListener(dailyReportIpcEvents.changed, listener)
    }
  },
  command: (input: DailyCommand) => invokeIpcContract(dailyReportIpc.command, input),
}
