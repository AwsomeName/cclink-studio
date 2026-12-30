import { create } from 'zustand'

const reasons = {
  unavailable: '会话已变化，请重新选择回复',
  archived: '会话已归档',
  protected: '受保护的会话不能创建分支',
  unsupported: '当前 AI 暂不支持分支',
  remote: '暂不支持分支',
  disconnected: '远端主机已断开',
  restoring: '正在恢复远端会话',
  read: '读取远端会话失败，请刷新会话',
  chatDisabled: '尚未开启远端对话',
  waiting: '有待处理的审批或提问',
  running: '任务正在执行',
  queued: '还有待发送消息',
  handoff: '正在交接会话',
  delivery: '消息投递尚未确认，请先核对',
  held: '消息发送已暂停，请先处理',
  busy: '正在处理会话操作',
  creating: '正在创建分支，请勿重复操作',
  missing: '该回复未记录分支位置',
  unfinished: '该轮未正常完成，无法从这里新建分支',
  earlier: '请从该轮最后一条回复新建分支',
  summary: '该轮仅保留摘要，无法精确分支',
  previous: '请回到原会话创建分支',
  verify: '请先刷新并核对远端会话列表',
  verifyLocal: '请先核对本地会话列表和运行状态',
}
export type BranchBlock = keyof typeof reasons
export const branchReason = (code: BranchBlock) => reasons[code]
export type BranchAvailability = { ok: true } | { ok: false; code: BranchBlock; reason: string }
export type Surface = 'center' | 'side'

type Feedback = { messageId: string } & (
  | { pending: true }
  | { pending: false; error: string; retryable: boolean; verify?: CheckBranchList['code'] }
)
// Only transient UI feedback lives here. Session and turn facts stay in the adapters.
export const useBranchFeedback = create<ReadonlyMap<string, Feedback>>(() => new Map())
function setFeedback(key: string, value?: Feedback) {
  const next = new Map(useBranchFeedback.getState())
  if (value) next.set(key, value)
  else next.delete(key)
  useBranchFeedback.setState(next, true)
}

export class NonRetryableBranchError extends Error {}

export class CheckBranchList extends NonRetryableBranchError {
  constructor(
    message: string,
    readonly code: 'verify' | 'verifyLocal' = 'verify',
  ) {
    super(message + ' ' + reasons[code] + '。')
  }
}

export function branchActions(
  scope: (id: string) => string,
  block: (id: string, messageId: string) => BranchBlock | undefined,
  execute: (id: string, messageId: string, surface: Surface) => Promise<void>,
  refresh?: () => Promise<void>,
) {
  function availability(id: string, messageId: string): BranchAvailability {
    const feedback = useBranchFeedback.getState().get(scope(id))
    const code = feedback?.pending ? 'creating' : (feedback?.verify ?? block(id, messageId))
    return code ? { ok: false, code, reason: reasons[code] } : { ok: true }
  }
  return {
    scope,
    availability,
    refresh,
    dismiss(id: string, feedback?: Feedback) {
      const key = scope(id)
      if (feedback && !feedback.pending && useBranchFeedback.getState().get(key) === feedback)
        setFeedback(key)
    },
    async create(id: string, messageId: string, surface: Surface) {
      const result = availability(id, messageId)
      if (!result.ok) throw Error(result.reason)
      const key = scope(id)
      setFeedback(key, { messageId, pending: true })
      try {
        await execute(id, messageId, surface)
        setFeedback(key)
      } catch (error) {
        setFeedback(key, {
          messageId,
          pending: false,
          retryable: !(error instanceof NonRetryableBranchError),
          verify: error instanceof CheckBranchList ? error.code : undefined,
          error: error instanceof Error ? error.message : '分支创建失败',
        })
        throw error
      }
    },
  }
}
