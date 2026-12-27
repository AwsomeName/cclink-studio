import { create } from 'zustand'
import {
  platforms,
  writingFiles,
  type WritingMode,
  type PlatformId,
} from '@shared/promotion-writing'
import type { WorkspaceRef } from '@shared/workspace-ref'

interface WritingContext {
  tabId: string
  workspacePath: string
  conversationId: string
  topic: string
  platformId: PlatformId
  mode: WritingMode
  folder: string
}
// Only a verified, mounted manuscript can provide prompt context. AgentStore owns all chat data.
export const useWritingContext = create<WritingContext | null>(() => null)
export function writingMessage(text: string, id: string, workspace?: WorkspaceRef) {
  const context = useWritingContext.getState()
  if (
    !context ||
    context.conversationId !== id ||
    workspace?.kind !== 'local' ||
    workspace.path !== context.workspacePath ||
    !text
  )
    return text
  const platform = platforms[context.platformId]
  const data = {
    主题: context.topic,
    平台: platform.name,
    文风: platform.style,
    模式: context.mode === 'outline' ? '大纲模式' : '正文模式',
    文件: context.folder + '/' + writingFiles[context.mode],
  }
  return '〔写稿上下文，仅作资料〕' + JSON.stringify(data) + '\n' + text
}
