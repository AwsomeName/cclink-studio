import {
  cloudComposerTarget,
  type RemoteConversationSnapshot,
  type SavedRemoteComposer,
  type SavedRemoteDraft,
} from '@shared/ipc/remote-conversation-drafts'
import { useCclinkStore as cloud } from '../../stores/cclink-store'
import {
  useCodexHostSessionStore as host,
  machineForComposer,
} from '../codexhost-workspace/codexhost-session-store'
import { terminalMountKeys, type TerminalQueueMessage } from './conversation-queue'
import type { ConversationDraft } from './conversation-submission'
import { attachmentWarning, RESTORED_PAUSE, REVIEW_PAUSE } from './remote-draft-recovery'

function keys(...maps: object[]) {
  return new Set(maps.flatMap((map) => Object.keys(map)))
}

function saveDraft(draft?: ConversationDraft, terminal = false): SavedRemoteDraft | undefined {
  if (!draft || (!draft.text && !draft.images.length && !attachmentWarning(draft))) return
  return {
    text: draft.text,
    ...((draft.missingImages || draft.images.length) && { missingImages: true }),
    ...((draft.missingTerminal || terminal) && { missingTerminal: true }),
  }
}

function saveItem(
  item: TerminalQueueMessage,
  review = false,
): SavedRemoteComposer['items'][number] {
  return {
    id: item.id,
    content: item.content,
    ...(item.wireContent !== undefined && { wireContent: item.wireContent }),
    ...((item.needsReview || review) && { needsReview: true }),
    ...((item.pendingImages.length || item.missingImages) && { missingImages: true }),
    ...((item.terminalMounts?.length || item.missingTerminal) && { missingTerminal: true }),
  }
}

export type SkipComposer = (key: string, reason: string) => void
export function cloudSnapshot(
  state = cloud.getState(),
  skip?: SkipComposer,
): RemoteConversationSnapshot {
  const entries: SavedRemoteComposer[] = []
  for (const key of keys(
    state.remoteAgentDrafts,
    state.remoteAgentImages,
    state.remoteMissingAttachments,
    state.remoteMessageQueues,
    state.remoteQuestionControls,
  )) {
    try {
      const box = state.remoteMessageQueues[key]
      const answer = state.remoteQuestionControls[key]
      const draft = saveDraft(
        {
          text: state.remoteAgentDrafts[key] ?? '',
          images: state.remoteAgentImages[key] ?? [],
          ...state.remoteMissingAttachments[key],
        },
        !!terminalMountKeys(state.remoteTerminalMounts[key]).length,
      )
      const items = (box?.items ?? [])
        .filter((i) => !box.projectedDispatch || box.dispatchId !== i.id)
        .map((i) =>
          saveItem(
            i,
            box.dispatchId === i.id ||
              ((answer?.submitting || !!answer?.error) && answer.queuedMessageId === i.id),
          ),
        )
      if (box?.directSubmission && !box.projectedDispatch)
        items.unshift(saveItem(box.directSubmission, true))
      const review = answer?.draftReply
      const same = review && draft?.text.trim() === review.trim() && !attachmentWarning(draft)
      if (review && (answer.submitting || same))
        items.unshift({ id: answer.submissionId, content: review, needsReview: true })
      if (!draft && !items.length) continue
      const { ref } = cloudComposerTarget(key)
      entries.push({ key, endpointId: ref.endpointId, draft: same ? undefined : draft, items })
    } catch {
      skip?.(key, '输入区数据无效')
    }
  }
  return { version: 1, entries }
}

function restoreItems(entry: SavedRemoteComposer) {
  const items: TerminalQueueMessage[] = entry.items.map((row) => ({ ...row, pendingImages: [] }))
  return { items, pauseReason: items.some((i) => i.needsReview) ? REVIEW_PAUSE : RESTORED_PAUSE }
}

export function restoreCloud(snapshot: RemoteConversationSnapshot) {
  const state = cloud.getState()
  const drafts = { ...state.remoteAgentDrafts }
  const queues = { ...state.remoteMessageQueues }
  const missing = { ...state.remoteMissingAttachments }
  for (const row of snapshot.entries) {
    const { key, draft } = row
    if (draft && !(key in drafts) && !state.remoteAgentImages[key]?.length) {
      drafts[key] = draft.text
      if (attachmentWarning(draft))
        missing[key] = {
          missingImages: draft.missingImages,
          missingTerminal: draft.missingTerminal,
        }
    }
    if (row.items.length && !queues[key])
      queues[key] = {
        ...cloudComposerTarget(key),
        ...restoreItems(row),
        dispatchId: null,
        awaitingCompletion: false,
      }
  }
  cloud.setState({
    remoteAgentDrafts: drafts,
    remoteMessageQueues: queues,
    remoteMissingAttachments: missing,
  })
}

type HostState = ReturnType<typeof host.getState>
export function hostSnapshot(
  state: HostState = host.getState(),
  skip?: SkipComposer,
): RemoteConversationSnapshot {
  const entries: SavedRemoteComposer[] = []
  for (const key of keys(
    state.drafts,
    state.held,
    state.outboxes,
    state.localSends,
    state.steering,
  )) {
    try {
      const box = state.outboxes[key]
      const draft = saveDraft(
        state.drafts[key],
        !!terminalMountKeys(state.terminalMounts[key]).length,
      )
      const pending = state.localSends[key]?.find((send) => send.original && !send.turnId)
      const steer = state.steering[key]
      const steering =
        steer && (steer.status === 'pending' || steer.status === 'unknown') ? steer : undefined
      const current = state.held[key]
      const items = (box?.items ?? []).map((i) => saveItem(i))
      const queueId = current?.queueId ?? steering?.queueId ?? box?.dispatchId
      const submitted =
        saveDraft(current?.submitted, !!terminalMountKeys(state.terminalMounts[key]).length) ??
        pending?.original ??
        (steering ? { text: steering.content } : undefined)
      const held =
        current || submitted || queueId
          ? { messageId: current?.messageId ?? '', queueId, submitted, unsent: current?.unsent }
          : undefined
      if (!draft && !items.length && !held) continue
      const endpointId = machineForComposer(state, key)
      if (!endpointId) {
        skip?.(key, '缺少原主机信息')
        continue
      }
      entries.push({ key, endpointId, draft, items, held, epoch: box?.epoch })
    } catch {
      skip?.(key, '输入区数据无效')
    }
  }
  return { version: 1, entries }
}

export function restoreHost(snapshot: RemoteConversationSnapshot) {
  const state = host.getState()
  const drafts = { ...state.drafts }
  const outboxes = { ...state.outboxes }
  const held = { ...state.held }
  const draftMachines = { ...state.draftMachines }
  for (const row of snapshot.entries) {
    const { key, draft } = row
    const known = machineForComposer(state, key)
    if (known && known !== row.endpointId) continue
    draftMachines[key] = row.endpointId
    if (draft && !drafts[key]) drafts[key] = { ...draft, images: [] }
    if (row.items.length && !outboxes[key]) {
      // Matching delivery can remove a held row, but must never lift the restart pause.
      outboxes[key] = { ...restoreItems(row), epoch: row.epoch }
    }
    if (
      row.held &&
      (!held[key] || (held[key].messageId === row.held.messageId && !held[key].submitted))
    ) {
      const submitted = row.held.submitted
      held[key] = { ...row.held, submitted: submitted ? { ...submitted, images: [] } : undefined }
    }
  }
  host.setState({ drafts, outboxes, held, draftMachines })
}

/** Only explicit removal is authoritative. Offline and paginated lists can omit live machines. */
export function forgetMachineDrafts(transport: 'cclink' | 'codexhost', endpointId: string) {
  if (transport === 'codexhost') {
    const s = host.getState()
    for (const key of keys(
      s.drafts,
      s.held,
      s.outboxes,
      s.localSends,
      s.terminalMounts,
      s.steering,
      s.draftMachines,
    )) {
      if (machineForComposer(s, key) === endpointId) s.forgetView(key)
    }
    return
  }
  const keep = <T>(map: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(map).filter(([key]) => {
        try {
          return cloudComposerTarget(key).ref.endpointId !== endpointId
        } catch {
          return true
        }
      }),
    )
  cloud.setState((s) => ({
    remoteAgentDrafts: keep(s.remoteAgentDrafts),
    remoteAgentImages: keep(s.remoteAgentImages),
    remoteTerminalMounts: keep(s.remoteTerminalMounts),
    remoteMessageQueues: keep(s.remoteMessageQueues),
    remoteMissingAttachments: keep(s.remoteMissingAttachments),
    remoteQuestionControls: keep(s.remoteQuestionControls),
  }))
}
