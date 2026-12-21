import { defineIpcCall } from './contract'

/**
 * disabled＝未开启；installing＝下载中；unpaired＝等待配对码；starting＝正在连接；
 * online＝可被远程使用；waiting＝暂时连不上，自动重试；conflict＝这台电脑已有另一份 Agent 在运行；
 * failed＝需要用户处理。
 */
export type CclinkAgentHostPhase =
  | 'disabled'
  | 'installing'
  | 'unpaired'
  | 'starting'
  | 'online'
  | 'waiting'
  | 'conflict'
  | 'failed'

export interface CclinkAgentHostStatus {
  supported: boolean
  enabled: boolean
  phase: CclinkAgentHostPhase
  /** 给用户看的原因或进度；没有则为 null。 */
  detail: string | null
  version: string | null
  /** 已下载、等空闲时切换的版本。 */
  pendingVersion: string | null
  lastCheckedAt: number | null
  updateError: string | null
  pairing: boolean
  /** 本机 Agent 在云端的主机 ID（与已配对主机列表的 ID 相同）；未下载或未读到时为 null。 */
  agentId: string | null
}

export interface CclinkAgentHostResult {
  success: boolean
  status: CclinkAgentHostStatus
  error?: string
}

export interface CclinkAgentHostApiContract {
  getStatus(): Promise<CclinkAgentHostStatus>
  enable(): Promise<CclinkAgentHostResult>
  disable(): Promise<CclinkAgentHostResult>
  /** 配对码只经标准输入传给 Agent，不写日志。 */
  pair(setupCode: string): Promise<CclinkAgentHostResult>
  checkForUpdate(): Promise<CclinkAgentHostResult>
  /** 立即重启 Agent；有已下载的新版时同时切换。会中断正在运行的远程任务。 */
  restart(): Promise<CclinkAgentHostResult>
  /** 让本机 Agent 报告自己的主机 ID（一次云端 ping），用于在主机列表中标出“这台电脑”。 */
  identify(): Promise<CclinkAgentHostStatus>
  /** 清除本机 Agent 的身份、全部配对和会话；云端旧主机记录不会因此删除。 */
  resetPairing(): Promise<CclinkAgentHostResult>
}

export const cclinkAgentHostIpc = {
  getStatus: defineIpcCall<[], CclinkAgentHostStatus>('cclink-agent-host:getStatus'),
  enable: defineIpcCall<[], CclinkAgentHostResult>('cclink-agent-host:enable'),
  disable: defineIpcCall<[], CclinkAgentHostResult>('cclink-agent-host:disable'),
  pair: defineIpcCall<[setupCode: string], CclinkAgentHostResult>('cclink-agent-host:pair'),
  checkForUpdate: defineIpcCall<[], CclinkAgentHostResult>('cclink-agent-host:checkForUpdate'),
  restart: defineIpcCall<[], CclinkAgentHostResult>('cclink-agent-host:restart'),
  identify: defineIpcCall<[], CclinkAgentHostStatus>('cclink-agent-host:identify'),
  resetPairing: defineIpcCall<[], CclinkAgentHostResult>('cclink-agent-host:resetPairing'),
} as const
