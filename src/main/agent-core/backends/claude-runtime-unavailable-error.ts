import type { ClaudeRuntimeErrorCode } from '../../../shared/claude-runtime'

/** Studio Key 通道的 Claude 运行时不可用；携带错误码，供 IPC 决定是否给出启用入口。 */
export class ClaudeRuntimeUnavailableError extends Error {
  readonly code: ClaudeRuntimeErrorCode

  constructor(code: ClaudeRuntimeErrorCode, message: string) {
    super(message)
    this.name = 'ClaudeRuntimeUnavailableError'
    this.code = code
  }
}
