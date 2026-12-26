import { vi } from 'vitest'
import type {
  ClaudeActiveQuery,
  ClaudeForkSessionInput,
  ClaudeForkSessionResult,
  ClaudeModelInfo,
  ClaudeNativeCommandInfo,
  ClaudeQueryCallbacks,
  ClaudeQueryStartOptions,
  ClaudeSdkMessage,
  ClaudeTransport,
  ClaudeUsageProbeResponse,
  ClaudeUserMessage,
} from './claude-transport-types'

export interface MockClaudeQueryRequest {
  prompt: AsyncIterable<ClaudeUserMessage>
  options: ClaudeQueryStartOptions & {
    pathToClaudeCodeExecutable: string
    hooks?: {
      PreToolUse: Array<{
        timeout: number
        hooks: Array<NonNullable<ClaudeQueryCallbacks['onPreToolUse']>>
      }>
    }
    canUseTool?: NonNullable<ClaudeQueryCallbacks['onCanUseTool']>
  }
  callbacks?: ClaudeQueryCallbacks
}

export interface MockRawClaudeQuery extends AsyncIterable<unknown> {
  close?: () => void
  forceKill?: () => void
  pid?: number | null
  getContextUsage?: () => Promise<unknown>
  supportedCommands?: () => Promise<ClaudeNativeCommandInfo[]>
  supportedModels?: () => Promise<ClaudeModelInfo[]>
  initializationResult?: () => Promise<Record<string, unknown>>
  getUsage?: () => Promise<ClaudeUsageProbeResponse>
}

export function createMockClaudeTransport(
  queryMock: (request: MockClaudeQueryRequest) => MockRawClaudeQuery | Promise<MockRawClaudeQuery>,
  forkMock?: (input: ClaudeForkSessionInput) => Promise<ClaudeForkSessionResult>,
): ClaudeTransport {
  return {
    async startQuery(
      options: ClaudeQueryStartOptions,
      callbacks?: ClaudeQueryCallbacks,
    ): Promise<ClaudeActiveQuery> {
      const queue: ClaudeUserMessage[] = []
      let ended = false
      let wake: (() => void) | null = null
      const wakeReader = (): void => {
        const notify = wake
        wake = null
        notify?.()
      }

      const prompt: AsyncIterable<ClaudeUserMessage> = {
        [Symbol.asyncIterator]: () => ({
          async next() {
            while (true) {
              if (queue.length > 0) return { value: queue.shift()!, done: false }
              if (ended) return { value: undefined, done: true }
              await new Promise<void>((resolve) => {
                wake = resolve
              })
            }
          },
        }),
      }

      const compatOptions: MockClaudeQueryRequest['options'] = {
        ...options,
        pathToClaudeCodeExecutable: options.executablePath,
        ...(callbacks?.onPreToolUse
          ? {
              hooks: {
                PreToolUse: [
                  {
                    timeout: options.preToolUseTimeoutSec ?? 75,
                    hooks: [callbacks.onPreToolUse],
                  },
                ],
              },
            }
          : {}),
        ...(callbacks?.onCanUseTool ? { canUseTool: callbacks.onCanUseTool } : {}),
      }

      let raw: MockRawClaudeQuery
      try {
        raw = await queryMock({ prompt, options: compatOptions, callbacks })
      } catch (error) {
        ended = true
        wakeReader()
        throw error
      }
      const close = raw.close ?? vi.fn()
      const forceKill = raw.forceKill ?? vi.fn()
      return {
        get pid() {
          return raw.pid ?? null
        },
        pushUserMessage(message: ClaudeUserMessage) {
          if (ended) throw new Error('当前输入通道已关闭')
          queue.push(message)
          wakeReader()
        },
        closeInput() {
          ended = true
          wakeReader()
        },
        getContextUsage: () => raw.getContextUsage?.() ?? Promise.resolve(null),
        supportedCommands: () => raw.supportedCommands?.() ?? Promise.resolve([]),
        supportedModels: () => raw.supportedModels?.() ?? Promise.resolve([]),
        initializationResult: () => raw.initializationResult?.() ?? Promise.resolve({}),
        getUsage: () =>
          raw.getUsage?.() ?? Promise.resolve({ supported: false, reason: 'unsupported' }),
        close: () => {
          ended = true
          wakeReader()
          close()
        },
        forceKill,
        [Symbol.asyncIterator]: () =>
          raw[Symbol.asyncIterator]() as AsyncIterator<ClaudeSdkMessage>,
      }
    },
    forkSession(input: ClaudeForkSessionInput) {
      if (!forkMock) throw new Error('forkSession mock not configured')
      return forkMock(input)
    },
  }
}
