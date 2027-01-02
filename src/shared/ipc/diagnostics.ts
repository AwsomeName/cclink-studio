import type { DiagnosticLogSnapshot } from '../diagnostics'
import type { CodexRuntimeDiagnostic } from '../codex-runtime'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'
import {
  parseWorkspaceSwitchTraceInput,
  type WorkspaceSwitchTraceInput,
  type WorkspaceSwitchTraceReport,
} from '../workspace-switch-trace'
import {
  parseRendererLagWindowInput,
  type RendererLagWindowInput,
  type RuntimeLagReport,
} from '../runtime-lag'
import {
  parseRendererErrorInput,
  type RendererErrorEntry,
  type RendererErrorInput,
} from '../renderer-errors'

export interface DiagnosticsApiContract {
  getBrowserLoginTrace: () => Promise<string[]>
  getMainLogSnapshot: () => Promise<DiagnosticLogSnapshot>
  probeCodex: () => Promise<CodexRuntimeDiagnostic>
  /** 项目切换步骤轨迹：主进程同步落盘，强制退出后下次启动仍可读。 */
  recordSwitchTrace: (input: WorkspaceSwitchTraceInput) => Promise<void>
  getSwitchTrace: () => Promise<WorkspaceSwitchTraceReport | null>
  /** 运行期卡顿采样：界面每 10 秒上报一次长帧统计，主进程合并到同一时间窗口。 */
  reportRendererLag: (input: RendererLagWindowInput) => Promise<void>
  getRuntimeLag: () => Promise<RuntimeLagReport | null>
  /** 界面崩溃：主进程同步落盘，重新加载、重启后仍可读。 */
  recordRendererError: (input: RendererErrorInput) => Promise<void>
  getRendererErrors: () => Promise<RendererErrorEntry[]>
}

export const diagnosticsIpc = {
  getBrowserLoginTrace: defineNoArgsIpc<string[]>('diagnostics:getBrowserLoginTrace'),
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
  reportRendererLag: defineIpcInvoke<[RendererLagWindowInput], void>(
    'diagnostics:reportRendererLag',
    (args) => {
      if (args.length !== 1) throw new Error('IPC diagnostics:reportRendererLag 需要 1 个参数')
      return [parseRendererLagWindowInput(args[0])]
    },
  ),
  getRuntimeLag: defineNoArgsIpc<RuntimeLagReport | null>('diagnostics:getRuntimeLag'),
  recordRendererError: defineIpcInvoke<[RendererErrorInput], void>(
    'diagnostics:recordRendererError',
    (args) => {
      if (args.length !== 1) throw new Error('IPC diagnostics:recordRendererError 需要 1 个参数')
      return [parseRendererErrorInput(args[0])]
    },
  ),
  getRendererErrors: defineNoArgsIpc<RendererErrorEntry[]>('diagnostics:getRendererErrors'),
} as const
