import type { AgentImageAttachment } from '@shared/ipc/agent'
import type { AgentMessage, AgentMountedResource } from '../../types'
import type { AgentConversationState } from './conversation-state'
import { imageImportBlockReason } from './image-import-jobs'
import { previewImages } from './image-retry-draft'

// A failed image Run restores its composer draft. Only that exact draft is replayable.
export function matchesQuotaDraft(c: AgentConversationState, last: AgentMessage) {
  const resources = last.resources ?? []
  const draft = c.pendingImages ?? []
  if (imageImportBlockReason('local:' + c.id)) return false
  if (!resources.length) return !c.input && !draft.length
  const replay = c.handoff?.replay
  return (
    c.input === (replay && replay.runId === c.lastRunId ? replay.draft : last.rawText) &&
    resources.length === draft.length &&
    resources.every((r, i) => {
      const img = draft[i]
      return (
        r.kind === 'image' &&
        r.id === img.id &&
        r.previewDataUrl === 'data:' + img.mediaType + ';base64,' + img.data
      )
    })
  )
}

// Use only Studio's own conversation assets. Never fetch a link or a local file path.
export async function readHistoryImages(id: string, refs: AgentMountedResource[]) {
  const images: AgentImageAttachment[] = []
  for (const r of refs) {
    let url = r.previewDataUrl
    if (!url && r.ref.imageAssetId) {
      const result = await window.cclinkStudio.agent.readMessageImage(id, r.ref.imageAssetId)
      if (result.success) url = result.dataUrl
    }
    // Older references may omit the byte count. Derive it from the verified
    // asset, without consulting the file name or any paths from the transcript.
    const data = url?.split(',', 2)[1]
    const size =
      r.ref.size ??
      (data ? (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : 0)
    const image = previewImages([{ ...r, ref: { ...r.ref, size }, previewDataUrl: url }])?.[0]
    if (!image) throw Error('历史图片不可用，请重新添加。未发送。')
    images.push(image)
  }
  return images
}
