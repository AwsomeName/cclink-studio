import { MAX_CODEXHOST_ATTACHMENT_BYTES } from '@shared/codexhost-workspace'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { ComposerEditorHandle } from '../agent-composer/composer-handle'
import { insertIntoDraft } from '../agent-composer/insert-composer-reference'
import { remoteReferenceError } from '../agent-conversations/payload'
import {
  checkLocalAttachments,
  confirmLocalAttachments,
  type AttachFilesResult,
} from '../context-actions/domains/tab-conversation-actions'
import { useCodexHostSessionStore } from './codexhost-session-store'

/**
 * A remote AI cannot read this Mac, so the files are copied to its computer first. The draft then
 * holds an ordinary inline reference to that copy, which queues, retries and sends like any other.
 */
export async function attachHostFiles(
  target: {
    ref: RemoteWorkspaceRef
    machineName: string
    draftKey: string
    editor: () => ComposerEditorHandle | null
  },
  paths: string[],
  imageNames: string[],
  current: () => boolean,
  onProgress: (label: string) => void,
): Promise<AttachFilesResult> {
  const { ref, machineName, draftKey } = target
  const validate = () => {
    if (!current()) throw Error('会话已切换，未附加文件')
  }
  const { files, errors } = await checkLocalAttachments(paths, validate)
  for (const [path, size] of files)
    if (size > MAX_CODEXHOST_ATTACHMENT_BYTES) {
      files.delete(path)
      errors.push(
        path.split('/').at(-1) +
          '：超过 ' +
          MAX_CODEXHOST_ATTACHMENT_BYTES / 1024 / 1024 +
          ' MB，无法传到远程主机',
      )
    }
  if (!files.size) return { cancelled: false, errors }
  validate()
  if (
    !(await confirmLocalAttachments(
      '将本机文件上传到“' + machineName + '”并附加到本条消息？',
      '会在该主机的 CodexHost 附件目录保存一份副本，供远程 AI 读取。',
      [...files.keys()],
      imageNames,
      errors,
    ))
  )
    return { cancelled: true, errors: [] }
  let index = 0
  for (const path of files.keys()) {
    validate()
    const label = path.split('/').at(-1)!
    index += 1
    onProgress('正在上传 ' + label + (files.size > 1 ? '（' + index + '/' + files.size + '）' : ''))
    const result = await window.cclinkStudio.codexHostWorkspace.attachFile({ ref, path })
    validate()
    if (!result.success) {
      errors.push(label + '：' + result.error.message)
      continue
    }
    const store = useCodexHostSessionStore.getState()
    const mounted = store.terminalMounts[draftKey] ?? []
    try {
      insertIntoDraft(
        {
          scope: draftKey,
          editor: target.editor(),
          value: store.drafts[draftKey]?.text ?? '',
          write: (text) =>
            store.updateDraft(draftKey, (draft) => ({ ...draft, text }), ref.endpointId),
          validate: (value) =>
            remoteReferenceError(value, mounted, workspaceRefKey(ref)!, ref.transport),
        },
        {
          kind: 'file',
          label,
          detail: result.value.path + ' · ' + result.value.bytes + ' B',
          ref: { type: 'file', path: result.value.path, workspaceKey: workspaceRefKey(ref) },
        },
      )
    } catch (error) {
      errors.push(label + '：' + (error as Error).message)
    }
  }
  return { cancelled: false, errors }
}
