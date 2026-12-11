import type { DiagnosticLogSnapshot } from '../diagnostics'
import type { CodexRuntimeDiagnostic } from '../codex-runtime'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'
import {
  parseWorkspaceSwitchTraceInput,
  type WorkspaceSwitchTraceInput,
  type WorkspaceSwitchTraceReport,
} from '../workspace-switch-trace'

export interface DiagnosticsApiContract {
  getMainLogSnapshot: () => Promise<DiagnosticLogSnapshot>
  probeCodex: () => Promise<CodexRuntimeDiagnostic>
  /** 项目切换步骤轨迹：主进程同步落盘，强制退出后下次启动仍可读。 */
  recordSwitchTrace: (input: WorkspaceSwitchTraceInput) => Promise<void>
  getSwitchTrace: () => Promise<WorkspaceSwitchTraceReport | null>
}

export const diagnosticsIpc = {
  getMainLogSnapshot: defineNoArgsIpc<DiagnosticLogSnapshot>('diagnostics:getMainLogSnapshot'),
  probeCodex: defineNoArgsIpc<CodexRuntimeDiagnostic>('diagnostics:probeCodex'),
  recordSwitchTrace: defineIpcInvoke<[WorkspaceSwitchTraceInput], void>(
    'diagnostics:recordSwitchTrace',
    (args) => {
      if (args.length !== 1) throw new Error('IPC diagnostics:recordSwitchTrace 需要 1 个参数')
      return [parseWorkspaceSwitchTraceInput(args[0])]
    },
  ),
  getSwitchTrace: defineNoArgsIpc<WorkspaceSwitchTraceReport | null>('diagnostics:getSwitchTrace'),
} as const
