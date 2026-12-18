import type { AgentSupplementInput, AgentSupplementResult } from '../../shared/agent-protocol'

/** One instance per live native turn. A lost acknowledgement must never cause a second delivery. */
export class TurnSupplements<T extends AgentSupplementResult = AgentSupplementResult> {
  private readonly receipts = new Map<string, Promise<T>>()
  private waiting = false

  submit(messageId: string, send: () => Promise<T>): Promise<T | AgentSupplementResult> {
    const previous = this.receipts.get(messageId)
    if (previous) return previous
    if (this.waiting)
      return Promise.resolve({ status: 'rejected', error: '上一条补充仍未确认，请核对任务状态' })
    if (this.receipts.size >= 50)
      return Promise.resolve({ status: 'rejected', error: '本轮补充次数已达上限，请等待完成' })
    this.waiting = true
    const receipt = send().then(
      (result) => {
        this.waiting = result.status === 'unknown'
        return result
      },
      (error) => {
        this.waiting = false
        throw error
      },
    )
    this.receipts.set(messageId, receipt)
    return receipt
  }
}

export function steerParams(
  threadId: string,
  turnId: string,
  input: Pick<AgentSupplementInput, 'content' | 'messageId'>,
) {
  return {
    threadId,
    expectedTurnId: turnId,
    clientUserMessageId: input.messageId,
    input: [{ type: 'text', text: input.content, text_elements: [] }],
  }
}
