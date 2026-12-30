import type { Deployment } from '@shared/ipc/cloud-services'
export const phases: Record<Deployment['phase'], string> = {
  unknown: '受理未知，重查原任务',
  queued: '已受理 / 排队中',
  running: '执行中',
  waiting: '等待审批',
  failed: '流水线失败或已取消',
  checking: '待核验版本、流量与健康',
  verified: '已验证',
  abnormal: '线上版本或健康检查异常',
  superseded: '已被覆盖',
}
