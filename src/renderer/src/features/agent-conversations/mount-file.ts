import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { useAgentStore } from '../../stores/agent-store'
import type { AgentMountedResource } from '../../types'
import { attachMarkdownImages, describeMarkdownImageAttach } from './markdown-image-attachments'

/**
 * Mounts a local file or folder. A Markdown file's local pictures go along as images (first ones
 * within the limit); the returned note says what happened to them.
 */
export async function mountFileResource(
  resource: AgentMountedResource,
  conversationId: string,
  workspaceRoot: string | null,
): Promise<string> {
  useAgentStore.getState().addMountedResource(resource, conversationId)
  const path = resource.ref.path
  if (resource.kind !== 'file' || !path || !isMarkdownDocumentPath(path)) return ''
  const file = await window.cclinkStudio.fs.readFile(path)
  if (file.encoding !== 'utf-8') return ''
  return describeMarkdownImageAttach(
    await attachMarkdownImages({
      conversationId,
      markdown: file.content,
      documentPath: path,
      workspaceRoot,
    }),
  )
}
