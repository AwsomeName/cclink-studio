import { attachmentWarning, queueBlock } from '../agent-conversations/remote-draft-recovery'
import { checkpointRemoteSend } from '../agent-conversations/remote-draft-flush'
import { parseMessageParts } from '@shared/message-parts'
import type { StateCreator } from 'zustand'
import type { CclinkRemoteMessage } from '@shared/cclink'
import {
  findReplyableRemoteQuestion,
  isRemoteQuestionReplyable,
  sessionMatchesRemoteWorkspace,
} from '@shared/cclink-runtime'
import { sameWorkspaceIdentity, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CclinkState } from '../../stores/cclink-store'
import { captureActiveWorkspaceTarget } from '../../stores/workspace-store'
import { SKIP_QUESTION_REPLY } from '../agent-conversations/question-skip'
import { remoteAgentComposerKey } from './remote-message-queue-state'

type RemoteQuestion = Extract<CclinkRemoteMessage, { type: 'userQuestion' }>
// Device messages can reuse an ID across requests. Bind the card, feedback and dispatch together.
export function remoteQuestionKey(message: RemoteQuestion): string {
  return JSON.stringify([message.id, message.requestId, message.toolUseId])
}

export type RemoteQuestionAnswerSource =
  | { kind: 'answers'; answers: Record<string, string[]> }
  | { kind: 'skip' }
  | { kind: 'draft' }
  | { kind: 'queued'; id: string }

export interface RemoteQuestionControl {
  submissionId: string
  questionKey: string
  submitting: boolean
  skipping?: boolean
  error: string | null
  draftReply?: string
  queuedMessageId?: string
  /** null records a confirmed skip without presenting it as user-entered text. */
  replyTexts: Record<string, string | null>
}

export { findReplyableRemoteQuestion, isRemoteQuestionReplyable }

export interface RemoteQuestionSlice {
  /** Submission UI only; question resolution remains owned by main-process messages. */
  remoteQuestionControls: Record<string, RemoteQuestionControl>
  answerRemoteQuestion(
    ref: RemoteWorkspaceRef,
    sessionId: string,
    questionKey: string,
    source: RemoteQuestionAnswerSource,
  ): Promise<boolean>
}

export const createRemoteQuestionSlice: StateCreator<CclinkState, [], [], RemoteQuestionSlice> = (
  set,
  get,
) => ({
  remoteQuestionControls: {},
  answerRemoteQuestion: async (ref, sessionId, questionKey, source) => {
    const key = remoteAgentComposerKey(ref, sessionId)
    const state = get()
    if (state.remoteQuestionControls[key]?.submitting) return false
    const reject = (error: string): false => {
      set({ error })
      return false
    }
    const session = state.sessions.find((item) => item.id === sessionId)
    if (
      !state.session.loggedIn ||
      state.realtime.state !== 'online' ||
      !sameWorkspaceIdentity(captureActiveWorkspaceTarget().ref, ref) ||
      !session ||
      session.status === 'archived' ||
      !sessionMatchesRemoteWorkspace(session, ref)
    )
      return reject('当前远程会话不可回复，请检查连接和工作空间')
    const question = state.messages[key]?.find(
      (item) => item.type === 'userQuestion' && remoteQuestionKey(item) === questionKey,
    )
    if (
      !question ||
      !isRemoteQuestionReplyable(question) ||
      state.remoteQuestionControls[key]?.replyTexts[questionKey] === null
    )
      return reject('该问题已经结束或已回答，请在消息框中继续对话')
    if (
      source.kind !== 'answers' &&
      ((source.kind === 'skip' && question.status === 'expired') ||
        findReplyableRemoteQuestion(state.messages[key]) !== question ||
        (session.status !== 'active' && question.status !== 'expired'))
    )
      return reject('当前已不在等待该问题，请在消息框中继续对话')

    const queued =
      source.kind === 'queued'
        ? state.remoteMessageQueues[key]?.items.find((item) => item.id === source.id)
        : undefined
    if (
      source.kind === 'queued' &&
      (!queued || state.remoteMessageQueues[key]?.dispatchId === queued.id)
    )
      return reject('这条消息已经开始发送或不在队列中')
    const blocked = queued
      ? queueBlock(state.remoteMessageQueues[key].items, queued)
      : source.kind === 'draft'
        ? attachmentWarning(state.remoteMissingAttachments[key])
        : undefined
    if (blocked) return reject(blocked)
    const replyText =
      source.kind === 'skip'
        ? SKIP_QUESTION_REPLY
        : source.kind === 'draft'
          ? (state.remoteAgentDrafts[key] ?? '').trim()
          : source.kind === 'queued'
            ? queued!.content.trim()
            : undefined
    if (source.kind !== 'answers') {
      const images = source.kind === 'draft' ? state.remoteAgentImages[key] : queued?.pendingImages
      if (images?.length) return reject('当前问题只接收文字回复，请先处理图片附件')
      if (replyText && parseMessageParts(replyText).refs.length)
        return reject('回答提问不支持引用，请先移除引用')
      if (!replyText || replyText.length > 4096) return reject('请输入 1–4096 字的文字回复')
    }
    if (source.kind === 'answers') {
      const ids = new Set(question.questions.map((item) => item.id))
      const prompts = new Set(question.questions.map((item) => item.question))
      if (ids.size !== question.questions.length || prompts.size !== question.questions.length)
        return reject('问题编号或题目重复，请直接用文字回复')
      for (const item of question.questions) {
        const values = Object.hasOwn(source.answers, item.id) ? source.answers[item.id] : undefined
        if (
          !values?.length ||
          (!item.multiSelect && values.length > 1) ||
          (item.options?.length &&
            values.some((value) => !item.options?.some((option) => option.label === value)))
        )
          return reject('问题选项已更新，请重新确认答案')
        if (values.some((value) => parseMessageParts(value).refs.length))
          return reject('回答提问不支持引用，请先移除引用')
        if (values.join(', ').length > 4096) return reject('单题答案不能超过 4096 字')
      }
    }
    // A free-form reply applies to the entire question group. Preserve the user's words;
    // do not infer an option or fabricate an answer for any question.
    const answers =
      source.kind === 'answers'
        ? Object.fromEntries(
            question.questions.map((item) => [item.question, source.answers[item.id].join(', ')]),
          )
        : Object.fromEntries(question.questions.map((item) => [item.id, replyText!]))
    const submissionId = crypto.randomUUID()
    const replyTexts = { ...state.remoteQuestionControls[key]?.replyTexts }
    if (replyText && source.kind !== 'skip') replyTexts[questionKey] = replyText
    else delete replyTexts[questionKey]
    const accountId = state.session.user?.id
    const ownsSubmission = (): boolean =>
      get().session.user?.id === accountId &&
      get().remoteQuestionControls[key]?.submissionId === submissionId
    const finish = (error: string | null): void => {
      if (!ownsSubmission()) return
      set((current) => ({
        remoteQuestionControls: {
          ...current.remoteQuestionControls,
          [key]: {
            ...current.remoteQuestionControls[key],
            submitting: false,
            draftReply: error ? current.remoteQuestionControls[key].draftReply : undefined,
            skipping: false,
            error,
            ...(!error && source.kind === 'skip'
              ? { replyTexts: { ...replyTexts, [questionKey]: null } }
              : {}),
          },
        },
        ...(error ? { error } : {}),
        ...(error && queued && current.remoteMessageQueues[key]
          ? {
              remoteMessageQueues: {
                ...current.remoteMessageQueues,
                [key]: {
                  ...current.remoteMessageQueues[key],
                  pauseReason:
                    current.remoteMessageQueues[key].pauseReason ||
                    '问题回复未确认，原消息已保留；请检查后重试',
                },
              },
            }
          : {}),
      }))
    }
    set({
      error: null,
      remoteQuestionControls: {
        ...state.remoteQuestionControls,
        [key]: {
          submissionId,
          questionKey,
          submitting: true,
          ...(source.kind === 'draft' && { draftReply: replyText }),
          skipping: source.kind === 'skip',
          error: null,
          ...(queued ? { queuedMessageId: queued.id } : {}),
          replyTexts,
        },
      },
    })
    try {
      const saving = checkpointRemoteSend('cclink', key, true)
      if (saving) await saving
      if (!ownsSubmission()) return false
      const result = await window.cclinkStudio.cclink.answerQuestion({
        ref,
        sessionId,
        requestId: question.requestId,
        toolUseId: question.toolUseId,
        ...(source.kind === 'skip' ? { currentTurnOnly: true as const } : {}),
        answers,
      })
      if (!ownsSubmission()) return false
      if (!result.success) throw new Error(result.error || '远程问题回答失败')
      if (source.kind === 'draft') {
        get().clearRemoteAgentDraft(key, replyText)
        set((s) => ({
          remoteQuestionControls: {
            ...s.remoteQuestionControls,
            [key]: { ...s.remoteQuestionControls[key], draftReply: undefined },
          },
        }))
      }
      if (queued) {
        set((current) => {
          const queue = current.remoteMessageQueues[key]
          if (!queue) return current
          const items = queue.items.filter((item) => item.id !== queued.id)
          return {
            remoteMessageQueues: {
              ...current.remoteMessageQueues,
              [key]: { ...queue, items, pauseReason: items.length ? queue.pauseReason : null },
            },
          }
        })
      }
      // Refresh only from main; do not optimistically mark the question as answered.
      await get().loadMessages(sessionId, ref)
      if (!ownsSubmission()) return false
      finish(null)
      return true
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error))
      return false
    }
  },
})
