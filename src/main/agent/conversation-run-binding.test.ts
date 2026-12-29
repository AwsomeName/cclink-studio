import { expect, it, vi } from 'vitest'
import { prepareConversationRun, type ConversationRunBinding } from './conversation-run-binding'
const input = { conversationId: 'agent-1-local', runId: 'run' }
function provider(): ConversationRunBinding {
  return {
    prepareRun: async () => ({
      kind: 'capability',
      capability: { id: 'demo', mode: 'work' },
      contextText: '',
    }),
    finishRun: vi.fn(async () => {}),
  }
}
it('rejects overlapping claims and unwinds both preparations exactly once', async () => {
  const first = provider(),
    second = provider()
  await expect(prepareConversationRun([first, second], input)).rejects.toThrow('同时绑定')
  for (const owner of [first, second])
    expect(owner.finishRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ runId: 'run', failed: true }),
    )
})
it('pairs cancellation, late failure and shutdown with a single provider cleanup', async () => {
  const owner = provider()
  const binding = await prepareConversationRun([owner], input)
  await Promise.all([binding!.finish(true, '已取消'), binding!.finish(false)])
  expect(owner.finishRun).toHaveBeenCalledExactlyOnceWith({
    runId: 'run',
    failed: true,
    message: '已取消',
  })
})
