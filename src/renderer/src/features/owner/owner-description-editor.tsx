import { emptyDescriptionEditor, useDescriptionDrafts } from './owner-description-drafts'
import { useEffect, useState } from 'react'
import { MAX_DESCRIPTION_BYTES } from '@shared/owner/profile'

export function OwnerDescriptionEditor({
  ownerId,
  visible,
}: {
  ownerId: string
  visible: boolean
}) {
  const { base, draft, conflict, busy, saved, error } = useDescriptionDrafts(
    (s) => s.byOwner[ownerId] ?? emptyDescriptionEditor,
  )
  const { load, edit, save } = useDescriptionDrafts.getState()
  const [revealError, setRevealError] = useState('')
  const dirty = base !== null && base.content !== draft
  const tooLarge =
    draft.length > MAX_DESCRIPTION_BYTES ||
    new TextEncoder().encode(draft).length > MAX_DESCRIPTION_BYTES

  useEffect(() => {
    if (visible) void load(ownerId)
  }, [ownerId, visible, load])

  if (!visible) return null
  return (
    <div className="own-description-editor">
      <div className="own-people-desc-bar">
        <label htmlFor={'description-' + ownerId}>描述.md</label>
        <button
          onClick={() =>
            void window.cclinkStudio.ownerProfiles
              .reveal(ownerId)
              .catch((e) => setRevealError(String(e)))
          }
        >
          在访达中显示
        </button>
        {!conflict && (
          <button
            className="own-primary"
            disabled={!base || !dirty || busy || tooLarge}
            onClick={() => base && void save(ownerId, base.hash)}
          >
            保存描述
          </button>
        )}
        {saved && !dirty && <small role="status">已保存</small>}
      </div>
      {conflict && (
        <div role="alert" className="own-people-desc-bar">
          文件已被外部修改
          <label className="own-description-conflict-preview">
            外部版本（只读）
            <textarea readOnly value={conflict.content} />
          </label>
          <button disabled={busy} onClick={() => void load(ownerId, true)}>
            载入外部版本
          </button>
          <button disabled={busy || tooLarge} onClick={() => void save(ownerId, conflict.hash)}>
            覆盖
          </button>
        </div>
      )}
      {revealError && <div role="alert">{revealError}</div>}
      {error && (
        <div role="alert">
          {error}
          {!dirty && (
            <button disabled={busy} onClick={() => void load(ownerId, true)}>
              重新读取
            </button>
          )}
        </div>
      )}
      {tooLarge && <small role="alert">描述文件过大（上限 64 KB）</small>}
      <textarea
        id={'description-' + ownerId}
        className="own-people-desc"
        disabled={!base || busy}
        value={draft}
        onChange={(e) => edit(ownerId, e.target.value)}
      />
    </div>
  )
}
