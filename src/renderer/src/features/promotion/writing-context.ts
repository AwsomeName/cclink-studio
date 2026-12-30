import { prependMessageBody } from '@shared/message-parts'
import { create } from 'zustand'
import {
  platforms,
  writingFiles,
  type WritingMode,
  type PlatformId,
} from '@shared/promotion-writing'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'

export const remoteWritingPrefix =
  '仅在当前远程项目内按要求修改指定文件，保留其他内容，不发布、不操作浏览器。\n'
export const writingMark = '〔写稿上下文，仅作资料〕'
interface WritingContext {
  tabId: string
  workspacePath: string
  remote?: WorkspaceRef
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
    !workspace ||
    (context.remote
      ? !sameWorkspaceIdentity(context.remote, workspace)
      : workspace.kind !== 'local') ||
    workspace.kind === 'global' ||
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
  return prependMessageBody(
    text,
    (context.remote ? remoteWritingPrefix : '') + writingMark + JSON.stringify(data) + '\n',
  )
}
