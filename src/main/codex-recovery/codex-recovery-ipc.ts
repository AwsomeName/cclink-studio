import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION } from '../../shared/agent-conversation-persistence'
import { codexRecoveryIpc, type CodexRecoveryIpcResult } from '../../shared/ipc/codex-recovery'
import { bindIpcParser } from '../../shared/ipc/contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { CodexRecoveryService } from './codex-recovery-service'
import type { SavedConversationInput } from './compare'

const pathSchema = z.string().min(1).max(4096).refine(isAbsolute)
const ownerSchema = z.string().min(1).max(512).nullable()
const invalid = () => ({ success: false as const, error: '参数无效' })

interface ConversationSection {
  conversations?: Record<string, SavedConversationInput>
  conversationOrder?: string[]
  activeConversationId?: string | null
}

/** Reads local conversation records and writes recovered turns back through WorkspaceState. */
export function registerCodexRecoveryIpc(
  workspaceState: Pick<WorkspaceStateService, 'getSnapshot' | 'setSection'>,
  guard: TrustedRendererGuard,
  deps: {
    canAccess: (rendererId: number, workspacePath: string) => boolean
    isConversationBusy: (id: string) => boolean
    codexHome?: string
    claudeConfigDir?: string
  },
): void {
  const read = async (path: string, ownerKey: string | null): Promise<ConversationSection> =>
    ((await workspaceState.getSnapshot(path, ownerKey)).sections.agentConversations ??
      {}) as ConversationSection
  const service = (ownerKey: string | null) =>
    new CodexRecoveryService({
      codexHome: deps.codexHome,
      claudeConfigDir: deps.claudeConfigDir,
      isConversationBusy: deps.isConversationBusy,
      readConversations: async (path) =>
        Object.values((await read(path, ownerKey)).conversations ?? {}),
      writeConversations: async (path, changed) => {
        const current = await read(path, ownerKey)
        const order = current.conversationOrder ?? []
        await workspaceState.setSection(
          path,
          'agentConversations',
          {
            schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
            conversations: Object.fromEntries(changed.map((item) => [item.id, item])),
            conversationOrder: [
              ...order,
              ...changed.map((item) => item.id).filter((id) => !order.includes(id)),
            ],
            activeConversationId: current.activeConversationId ?? null,
          },
          ownerKey,
        )
      },
    })
  const run = async <T>(
    rendererId: number,
    path: string,
    action: () => Promise<T>,
  ): Promise<CodexRecoveryIpcResult<T>> => {
    try {
      if (!deps.canAccess(rendererId, path))
        return { success: false, error: '只能导入当前项目的会话' }
      return { success: true, value: await action() }
    } catch {
      return { success: false, error: '导入会话失败，请重试' }
    }
  }

  registerTrustedIpcContract(
    bindIpcParser(
      codexRecoveryIpc.scan,
      (args) => z.tuple([pathSchema, ownerSchema]).parse(args),
      invalid,
    ),
    guard,
    (event, path, ownerKey) => run(event.sender.id, path, () => service(ownerKey).scan(path)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexRecoveryIpc.apply,
      (args) =>
        z
          .tuple([pathSchema, ownerSchema, z.array(z.string().min(1).max(256)).min(1).max(5000)])
          .parse(args),
      invalid,
    ),
    guard,
    (event, path, ownerKey, threadIds) =>
      run(event.sender.id, path, () => service(ownerKey).apply(path, threadIds)),
  )
}
