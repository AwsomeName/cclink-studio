import { MANAGED_CLAUDE_SDK_MISSING_MESSAGE } from '../../../shared/claude-runtime'
import { RuntimeComponentInstallError } from '../../runtime-components/runtime-install-error'
import { ClaudeSdkBridge, type ClaudeSdkBridgeOptions } from './claude-sdk-bridge'
import type {
  ClaudeActiveQuery,
  ClaudeForkSessionInput,
  ClaudeForkSessionResult,
  ClaudeQueryCallbacks,
  ClaudeQueryStartOptions,
  ClaudeTransport,
} from './claude-transport-types'

export type ClaudeSdkUnavailableErrorCode = 'CLAUDE_SDK_MISSING' | 'CLAUDE_SDK_INTEGRITY_FAILED'

export class ClaudeSdkUnavailableError extends Error {
  readonly code: ClaudeSdkUnavailableErrorCode

  constructor(code: ClaudeSdkUnavailableErrorCode, message: string) {
    super(message)
    this.name = 'ClaudeSdkUnavailableError'
    this.code = code
  }
}

let defaultTransport: ClaudeTransport | null = null

const uninitializedTransport: ClaudeTransport = {
  async startQuery(
    _options: ClaudeQueryStartOptions,
    _callbacks?: ClaudeQueryCallbacks,
  ): Promise<ClaudeActiveQuery> {
    throw new ClaudeSdkUnavailableError('CLAUDE_SDK_MISSING', MANAGED_CLAUDE_SDK_MISSING_MESSAGE)
  },
  async forkSession(_input: ClaudeForkSessionInput): Promise<ClaudeForkSessionResult> {
    throw new ClaudeSdkUnavailableError('CLAUDE_SDK_MISSING', MANAGED_CLAUDE_SDK_MISSING_MESSAGE)
  },
}

/** Registers the process-wide default ClaudeTransport (bound at bootstrap to RuntimeComponentManager). */
export function installDefaultClaudeTransport(transport: ClaudeTransport | null): void {
  defaultTransport = transport
}

export function getDefaultClaudeTransport(): ClaudeTransport {
  return defaultTransport ?? uninitializedTransport
}

/**
 * Wraps `RuntimeComponentManager.resolveManagedClaudeSdk()` into a `ClaudeSdkBridge`,
 * translating missing/corrupted SDK states into structured `ClaudeSdkUnavailableError`s.
 */
export function createManagedClaudeSdkBridge(
  resolveManagedSdk: () => Promise<{ entryPath: string }>,
  options?: Omit<ClaudeSdkBridgeOptions, 'resolveSdkEntryPath'>,
): ClaudeSdkBridge {
  return new ClaudeSdkBridge({
    ...options,
    resolveSdkEntryPath: async () => {
      try {
        return (await resolveManagedSdk()).entryPath
      } catch (error) {
        if (error instanceof ClaudeSdkUnavailableError) throw error
        const nodeCode =
          error instanceof Error && 'code' in error ? (error as NodeJS.ErrnoException).code : null
        if (nodeCode === 'ENOENT') {
          throw new ClaudeSdkUnavailableError(
            'CLAUDE_SDK_MISSING',
            MANAGED_CLAUDE_SDK_MISSING_MESSAGE,
          )
        }
        if (
          error instanceof RuntimeComponentInstallError &&
          (error.code === 'BINARY_INTEGRITY_FAILED' ||
            error.code === 'PACKAGE_INTEGRITY_FAILED' ||
            error.code === 'PACKAGE_CONTENT_INVALID' ||
            error.code === 'INSTALL_FAILED')
        ) {
          throw new ClaudeSdkUnavailableError(
            'CLAUDE_SDK_INTEGRITY_FAILED',
            `Claude 连接组件损坏或校验失败，请在 设置 → 组件管理 中修复（${error.message}）`,
          )
        }
        throw new ClaudeSdkUnavailableError(
          'CLAUDE_SDK_MISSING',
          MANAGED_CLAUDE_SDK_MISSING_MESSAGE,
        )
      }
    },
  })
}
