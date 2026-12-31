import { createContext, useContext, useRef } from 'react'
import type { AgentMessage } from '../../types'

export type Documents = Map<string, string[]>
export const ConversationDocuments = createContext<Documents | undefined>(undefined)

export function documentsForReply(
  message: AgentMessage,
  history: AgentMessage[] = [],
  writesOnly = false,
): Documents {
  const documents: Documents = new Map()
  function add(path: unknown, body?: unknown) {
    if (typeof path !== 'string' || !/\.[\w+-]{1,18}$/u.test(path) || /[\x00-\x1f\x7f]/u.test(path))
      return
    const name = path.split(/[\\/]/u).at(-1)!
    const heading =
      typeof body === 'string' ? /^#\s+(.+)$/mu.exec(body.slice(0, 2048))?.[1] : undefined
    for (const key of [name, name.slice(0, name.lastIndexOf('.')), heading]) {
      if (!key) continue
      const title = key.trim().normalize('NFC')
      const entries = documents.get(title) ?? []
      if (!entries.includes(path)) entries.push(path)
      documents.set(title, entries)
    }
  }
  const turn = [message]
  for (let i = history.findIndex((item) => item.id === message.id) - 1; i >= 0; i--) {
    const previous = history[i]
    turn.push(previous)
    if (previous.role === 'user') break
  }
  const success = new Set<string>()
  for (const item of turn) {
    if (!writesOnly)
      for (const resource of item.resources ?? []) {
        if (resource.kind === 'file' || resource.kind === 'file-range') add(resource.ref.path)
      }
    for (const block of item.content)
      if (!item.isStreaming && block.type === 'tool_result' && !block.is_error)
        success.add(block.tool_use_id)
  }
  for (const item of turn)
    for (const block of item.content) {
      if (block.type !== 'tool_use' || !success.has(block.id)) continue
      const { name, input } = block
      if (writesOnly && /read/i.test(name)) continue
      if (
        /^(?:mcp__cclink_studio__)?(?:editor_(?:write|read|save)|fs_(?:read|write)_file|Read|Write|Edit)$/u.test(
          name,
        )
      ) {
        add(input.filePath ?? input.file_path ?? input.path, input.content)
      } else if (name === '修改文件' && Array.isArray(input.paths)) {
        for (const path of input.paths) add(path)
      } else if (name === 'fileChange' && Array.isArray(input.changes)) {
        for (const change of input.changes) if (change?.kind?.type !== 'delete') add(change?.path)
      }
    }
  return documents
}

export function DocumentTitle({ text, open }: { text: string; open: (path: string) => void }) {
  const paths = useContext(ConversationDocuments)?.get(text.slice(1, -1).trim().normalize('NFC'))
  const dialog = useRef<HTMLDialogElement>(null)
  if (!paths?.length) return <>{text}</>
  return (
    <>
      <button
        type="button"
        className="conversation-markdown-file-link"
        title={paths.length === 1 ? '打开 ' + paths[0] : '选择同名文档'}
        onClick={() => (paths.length === 1 ? open(paths[0]) : dialog.current?.showModal())}
      >
        {text}
      </button>
      {paths.length > 1 && (
        <dialog className="conversation-document-picker" aria-label="选择同名文档" ref={dialog}>
          <strong>要打开哪份{text}？</strong>
          {paths.map((path) => (
            <button
              key={path}
              type="button"
              onClick={() => {
                dialog.current?.close()
                open(path)
              }}
            >
              {path}
            </button>
          ))}
          <button type="button" onClick={() => dialog.current?.close()}>
            取消
          </button>
        </dialog>
      )}
    </>
  )
}
