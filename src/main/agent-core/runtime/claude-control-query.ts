import { tmpdir } from 'node:os'
import { getDefaultClaudeTransport } from './claude-transport'
import type {
  ClaudeActiveQuery,
  ClaudeQueryStartOptions,
  ClaudeTransport,
} from './claude-transport-types'

/** Keep stdin open for SDK control requests without ever yielding a user message. */
export async function withClaudeControlQuery<T>(
  options: Pick<
    ClaudeQueryStartOptions,
    'lane' | 'executablePath' | 'env' | 'settings' | 'tools' | 'permissionMode'
  > & { onStderr?: (chunk: string) => void },
  signal: AbortSignal,
  read: (probe: ClaudeActiveQuery) => Promise<T>,
  transport: ClaudeTransport = getDefaultClaudeTransport(),
): Promise<T> {
  signal.throwIfAborted()
  const { onStderr, ...queryOptions } = options
  let cancel: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  let probe: ClaudeActiveQuery | null = null
  try {
    probe = await Promise.race([
      transport.startQuery(
        {
          ...queryOptions,
          cwd: tmpdir(),
          settingSources: [],
          strictMcpConfig: true,
          mcpServers: {},
          persistSession: false,
        },
        onStderr ? { onStderr } : undefined,
      ),
      cancelled,
    ])
    return await Promise.race([read(probe), cancelled])
  } finally {
    signal.removeEventListener('abort', cancel!)
    probe?.close()
  }
}
