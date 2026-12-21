import { query, type Options, type Query } from '@anthropic-ai/claude-agent-sdk'
import { tmpdir } from 'node:os'

/** Keep stdin open for SDK control requests without ever yielding a user message. */
export async function withClaudeControlQuery<T>(
  options: Pick<
    Options,
    | 'env'
    | 'pathToClaudeCodeExecutable'
    | 'spawnClaudeCodeProcess'
    | 'settings'
    | 'tools'
    | 'permissionMode'
  >,
  signal: AbortSignal,
  read: (probe: Query) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  const controller = new AbortController()
  const idle = (async function* (): AsyncGenerator<never> {
    if (!controller.signal.aborted)
      await new Promise<void>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(), { once: true }),
      )
  })()
  const probe = query({
    prompt: idle,
    options: {
      ...options,
      abortController: controller,
      cwd: tmpdir(),
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      persistSession: false,
    },
  })
  let cancel: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([read(probe), cancelled])
  } finally {
    signal.removeEventListener('abort', cancel!)
    controller.abort()
    probe.close()
  }
}
