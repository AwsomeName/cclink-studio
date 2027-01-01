import { GitBackupError } from '../git-backup/git-backup-error'

/** 同步过程中由本地数据（而非 Git 或网络）引起的失败。 */
export class SyncDataError extends Error {
  readonly code = 'COMPANY_DATA_ERROR' as const
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SyncDataError'
  }
}

/** 同步记录、日志和 IPC 共用的唯一错误分类。 */
export function transferErrorCode(error: unknown): string {
  return error instanceof GitBackupError || error instanceof SyncDataError
    ? error.code
    : 'GIT_TRANSFER_FAILED'
}
