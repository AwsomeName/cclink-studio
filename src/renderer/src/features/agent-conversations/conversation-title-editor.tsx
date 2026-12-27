import { useState } from 'react'

export function ConversationTitleEditor({
  title,
  annotation,
  onSave,
  onCancel,
}: {
  title: string
  annotation?: string
  /** An empty title means the editor is saving only the note. */
  onSave: (title: string, note: string) => void
  onCancel: () => void
}) {
  // The Host can replace the automatic title while the form is open.
  const [initialTitle] = useState(title)
  const [name, setName] = useState(initialTitle)
  const [note, setNote] = useState(annotation ?? '')
  return (
    <form
      className="conversation-inline-form"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onCancel()
        }
      }}
      onSubmit={(event) => {
        event.preventDefault()
        const next = name.trim()
        if (next) onSave(next === initialTitle.trim() ? '' : next, note.trim())
      }}
    >
      <label>
        会话标题
        <input
          autoFocus
          required
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        个人标注
        <input maxLength={80} value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div>
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button disabled={!name.trim()}>保存</button>
      </div>
    </form>
  )
}
