import type { CloudError } from '../../shared/cloud-storage'
const messages = {
  no_space: '本机目标卷空间不足，需保留 2 GB，请腾出空间再试',
  capacity_unknown: '无法确认本机目标卷可用空间，传输已停止',
  volume_changed: '目录、目标卷或临时文件已变化，请重新选择',
  unsupported: '仅支持有下载权限和明确版本、大小的普通文件',
  range: '下载范围或编码不匹配，已停止写入',
  range_end: '下载偏移已失效，需要重新核验',
  no_digest: '云端缺少可信摘要，保留临时文件待核验',
  archive_unavailable: '当前运行时不支持 Zstd 打包，请选择保持原目录',
  archive_invalid: '归档损坏或暂存包归属变化，请保留原件并重新选择',
  metadata: '检测到资源叉、未备份的扩展属性或属性读取失败，本机原件保留',
  unsafe_item: '目录含链接、特殊文件、跨卷、不可读或受保护项目，已停止',
  dirty: '文件有未保存修改或无法确认编辑状态，本机原件保留',
  conflict: '目标重名、版本已变或不可写，请另存或重新指定目标',
  source_changed: '源文件已变化或不是普通文件，请重新选择',
  unknown_task: '传输任务不存在或不属于此账号',
  session_expired: '上传会话失效，将从头重传',
  rate: '请求受限，稍后重试',
  quota: '上传量受限，已暂停该账号上传，请稍后手动恢复',
  storage_full: '云盘容量不足，请清理后续传',
  uncertain: '云端写入结果待核验，请重新核对，已保留原件',
  checksum: '完整文件摘要不一致，保留原件',
  workspace: '请在原本地项目中重新操作',
  unbound: '当前项目未绑定，请选择已有目录或创建项目目录',
  missing_root: '未找到 Studio 根目录，请选择已有目录或创建项目目录',
  ambiguous: '检测到同名目录，请按 ID 指定已有目录',
  unmapped: '路径存在重名、斜杠或父级不完整，不能唯一映射到 Colab。请按 ID 定位',
  offline: '连接 Google Drive 失败，请检查网络后重试',
  invalid_grant: '授权失效，请重新连接 Google Drive',
  not_connected: '未连接，请在 设置 → 素材与云服务 → Google Drive 管理',
  credential_capacity: '本地凭证库容量不足，云盘已暂停，请整理凭证后重试',
  credential_conflict: '凭证库已变化或不可用，请重新加载后重试',
  stale: '连接或操作目标已变化，请刷新',
  busy: '已有连接操作正在进行',
  scope: '需要 Google Drive 全盘读写授权',
  auth: '未完成 Google 授权，请重试',
  timeout: 'Google 授权超时，请重试',
  cancelled: '已取消',
  forbidden: '目标已失权、移入回收站或不存在',
  cursor: '分页已失效，请刷新',
  invalid_response: '无法核验 Google Drive 返回的数据',
  unavailable: '云盘服务不可用，请检查本地存储',
}
export class DriveError extends Error {
  item?: string
  constructor(
    readonly code: keyof typeof messages,
    readonly candidates?: import('../../shared/cloud-storage').CloudFile[],
    readonly delay?: number,
    readonly space?: import('../../shared/cloud-storage').DiskSpace,
  ) {
    super(messages[code])
  }
}
export function failure(error: unknown, stage: string): CloudError {
  const e = error instanceof DriveError ? error : new DriveError('unavailable')
  return {
    ok: false,
    stage,
    space: e.space,
    candidates: e.candidates,
    code: e.code,
    safeMessage: e.item ? e.message + ' · ' + e.item : e.message,
    retryable: ['offline', 'timeout', 'auth', 'busy', 'cursor'].includes(e.code),
    nextAction: ['invalid_grant', 'not_connected', 'scope'].includes(e.code)
      ? 'reconnect'
      : 'refresh',
  }
}
