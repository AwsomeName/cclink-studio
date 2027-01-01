import type { ToolExecutionContext } from '../agent-core/tools/types'

export interface BindingInput {
  conversationId: string
  runId: string
  workspacePath?: string
}
export type PreparedRun =
  | {
      kind: 'affair-discussion'
      policy: NonNullable<ToolExecutionContext['affairDiscussion']>
      contextText: string
    }
  | {
      kind: 'capability'
      builtin?: true
      capability: { id: string; mode: 'design' | 'work' }
      contextText: string
      executionRoot?: string
      assertCurrent?: () => void
    }
export interface ConversationRunBinding {
  prepareRun(input: BindingInput): Promise<PreparedRun | null>
  finishRun(input: { runId: string; failed: boolean; message?: string }): Promise<void>
}

// Pair preparation and cleanup even if a later provider rejects or claims the same conversation.
export async function prepareConversationRun(
  providers: readonly ConversationRunBinding[],
  input: BindingInput,
) {
  const owners: ConversationRunBinding[] = []
  const finish = async (failed: boolean, message?: string) => {
    const results = await Promise.allSettled(
      owners
        .splice(0)
        .map(async (owner) => owner.finishRun({ runId: input.runId, failed, message })),
    )
    for (const result of results)
      if (result.status === 'rejected')
        console.warn('[AgentBridge] 会话运行收尾失败', result.reason)
  }
  try {
    let run: PreparedRun | null = null
    for (const provider of providers) {
      const prepared = await provider.prepareRun(input)
      if (!prepared) continue
      owners.push(provider)
      if (run) throw Error('会话同时绑定了多个任务或能力，请先解除冲突')
      run = prepared
    }
    return run ? { run, finish } : null
  } catch (error) {
    await finish(true, '会话运行准备失败')
    throw error
  }
}
