import { z } from 'zod'
import { dailyCommand } from '../daily-report'
import { dailyReportIpc } from './daily-report'
import { bindIpcParser, ipcArgs } from './contract'
export const dailyReportIpcContracts = {
  command: bindIpcParser(dailyReportIpc.command, (args) =>
    ipcArgs(...z.tuple([dailyCommand]).parse(args)),
  ),
}
