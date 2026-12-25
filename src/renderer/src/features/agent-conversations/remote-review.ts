import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { canReview } from './handoff'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'

const store = useAgentStore.getState
const digest = async (text: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('')

export function reviewMaterial(c: AgentConversationState) {
  const boundary = c.messages.map((m) => m.id.startsWith('workspace-binding-')).lastIndexOf(true)
  return c.messages
    .slice(boundary + 1)
    .flatMap((m) => {
      if (m.id === 'welcome' || (m.role === 'system' && !m.id.startsWith('review-'))) return []
      const text = m.content
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('\n')
        .trim()
      return text ? [(m.role === 'user' ? '用户' : '助手') + ' · ' + text] : []
    })
    .slice(-6)
    .join('\n\n')
    .slice(-12000)
}

// A rejected preflight precedes turn/start. An uncertain write must never fall through.
export async function dispatchReview(id: string, machine: CodexHostMachine, text: string) {
  try {
    const hash = await digest(text)
    const now = store().conversations[id]
    if (!canReview(now) || !now.handoff?.switching || now.remoteReview || now.activeRunId) return
    const result = await window.cclinkStudio.codexHostWorkspace.startReview({
      machineId: machine.id,
      text,
    })
    if (!result.success) {
      store().addSystemMessage(
        '未启动远端评审 · ' +
          result.error.message +
          (result.error.code === 'CHAT_DISABLED' ? '。请先在该主机的远程项目中开启对话。' : ''),
        id,
      )
      return
    }
    if (!store().conversations[id]) return
    const receipt = {
      ...result.value,
      name: machine.name,
      machineId: machine.id,
      digest: hash,
    }
    store().addSystemMessage(
      '远端 Codex · ' +
        machine.name +
        ' · ' +
        (receipt.turnId ? '已发送，正在取回结果' : '回执待核实，只查询原任务') +
        '。可在算力位菜单中查看。',
      id,
    )
    store().updateHandoff(id, { remoteReview: receipt })
    void refreshReview(id)
  } catch {
    store().addSystemMessage('远端状态未确认，请到 CodexHost 检查，未重发。', id)
  }
}

// Only poll while the same reference is attached. Reloads require an explicit read, never a resend.
const reading = new Set<string>()
export async function refreshReview(id: string) {
  const receipt = store().conversations[id]?.remoteReview
  if (!receipt || reading.has(receipt.sessionId)) return
  const current = () => store().conversations[id]?.remoteReview === receipt
  reading.add(receipt.sessionId)
  let unconfirmedInterrupt: string | undefined
  try {
    for (let i = 0; i < 60 && current(); i++) {
      const result = await window.cclinkStudio.codexHostWorkspace.readSession({
        sessionId: receipt.sessionId,
        recent: true,
      })
      if (!current()) return
      if (!result.success) throw Error(result.error.message)
      const view = result.value
      if (
        view.removed ||
        view.session.id !== receipt.sessionId ||
        view.session.machineId !== receipt.machineId
      )
        throw Error('远端会话已移除或来源变化')
      const prior = receipt.previousTurnId
        ? view.turns.findIndex((t) => t.id === receipt.previousTurnId)
        : -1
      const newTurns = receipt.previousTurnId && prior < 0 ? [] : view.turns.slice(prior + 1)
      const turn = receipt.turnId
        ? view.turns.find((t) => t.id === receipt.turnId)
        : newTurns.length === 1
          ? newTurns[0]
          : undefined
      // The first Host snapshot can still be an empty placeholder. Re-read the
      // same turn before reporting an unexplained interruption. Never send again.
      const interrupted = turn?.state === 'interrupted' && !turn.interruptReason
      const verifyInterrupt = interrupted && unconfirmedInterrupt !== turn.id
      unconfirmedInterrupt = interrupted ? turn.id : undefined
      if (
        verifyInterrupt ||
        turn?.state === 'running-elsewhere' ||
        (!receipt.turnId &&
          turn?.state === 'running' &&
          !turn.items.some((item) => item.kind === 'user'))
      ) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        continue
      }
      if (turn && !receipt.turnId) {
        const user = turn.items.find((item) => item.kind === 'user')
        if (!user || receipt.imageCount || (await digest(user.text.trim())) !== receipt.digest)
          throw Error('未匹配原请求，请在远端核实')
        if (!current()) return
      }
      const finish = () => store().updateHandoff(id, { remoteReview: undefined })
      if (turn?.state === 'completed') {
        if (
          receipt.imageCount &&
          turn.items.find((item) => item.kind === 'user')?.images !== receipt.imageCount
        )
          throw Error('远端回报的图片数量不符，请核实原任务')
        const reply = turn.items
          .slice()
          .reverse()
          .find((item) => item.kind === 'assistant')
          ?.text.trim()
        if (!reply) throw Error('远端没有返回可用文字')
        store().addSystemMessage(
          '远端 Codex · ' +
            receipt.name +
            // Receipts left by the removed relay carry an answer, not a review.
            (receipt.automatic ? ' · 接手期间的回复\n' : ' · 以下是评审意见，仅供参考\n') +
            reply,
          id,
          { origin: 'review' },
        )
        finish()
        return
      }
      if (turn && (turn.state === 'failed' || turn.state === 'interrupted')) {
        store().addSystemMessage(
          (receipt.automatic ? '远端接手任务' : '远端评审') +
            (turn.state === 'failed' ? '失败' : '已中断') +
            '，未重发。',
          id,
        )
        finish()
        return
      }
      if (turn && turn.state !== 'running') throw Error('请在 CodexHost 核实任务状态或待审批项')
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
    if (current()) throw Error('仍未收到远端结果')
  } catch (error) {
    if (current())
      store().addSystemMessage(
        (error instanceof Error ? error.message : '读取远端失败') +
          '。在算力位菜单中重新查询，不会重发。',
        id,
      )
  } finally {
    reading.delete(receipt.sessionId)
  }
}
