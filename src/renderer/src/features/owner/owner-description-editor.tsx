import { useEffect, useEffectEvent, useState } from 'react'
import { MAX_DESCRIPTION_BYTES, type OwnerDescriptionSnapshot } from '@shared/owner/profile'

export function OwnerDescriptionEditor({
  ownerId,
  visible,
}: {
  ownerId: string
  visible: boolean
}) {
  const [base, setBase] = useState<OwnerDescriptionSnapshot | null>(null)
  const [draft, setDraft] = useState('')
  const [conflict, setConflict] = useState<OwnerDescriptionSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const dirty = base !== null && base.content !== draft
  const tooLarge =
    draft.length > MAX_DESCRIPTION_BYTES ||
    new TextEncoder().encode(draft).length > MAX_DESCRIPTION_BYTES

  async function load(isCurrent: () => boolean = () => true) {
    setBusy(true)
    setError('')
    try {
      const snapshot = await window.cclinkStudio.ownerProfiles.descriptionSnapshot(ownerId)
      if (isCurrent()) {
        setBase(snapshot)
        setDraft(snapshot.content)
        setConflict(null)
        setSaved(false)
      }
    } catch (e) {
      if (isCurrent()) setError(String(e))
    } finally {
      if (isCurrent()) setBusy(false)
    }
  }
  const loadWhenClean = useEffectEvent((isCurrent: () => boolean) => {
    if (!dirty) void load(isCurrent)
  })
  useEffect(() => {
    if (!visible) return
    let current = true
    loadWhenClean(() => current)
    return () => {
      current = false
    }
  }, [ownerId, visible])

  async function save(expectedHash: string) {
    setBusy(true)
    setError('')
    try {
      const result = await window.cclinkStudio.ownerProfiles.saveDescription(
        ownerId,
        draft,
        expectedHash,
      )
      if (result.status === 'conflict') {
        if (conflict) setError('外部版本再次变化，请重新选择。')
        setConflict(result.current)
      } else {
        setBase({ content: draft, hash: result.hash })
        setConflict(null)
        setSaved(true)
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  if (!visible) return null
  return (
    <div className="own-description-editor">
      <div className="own-people-desc-bar">
        <label htmlFor={'description-' + ownerId}>描述.md</label>
        <button
          onClick={() =>
            void window.cclinkStudio.ownerProfiles.reveal(ownerId).catch((e) => setError(String(e)))
          }
        >
          在访达中显示
        </button>
        {!conflict && (
          <button
            className="own-primary"
            disabled={!base || !dirty || busy || tooLarge}
            onClick={() => base && void save(base.hash)}
          >
            保存描述
          </button>
        )}
        {saved && !dirty && <small role="status">已保存</small>}
      </div>
      {conflict && (
        <div role="alert" className="own-people-desc-bar">
          文件已被外部修改
          <button disabled={busy} onClick={() => void load()}>
            载入外部版本
          </button>
          <button disabled={busy || tooLarge} onClick={() => void save(conflict.hash)}>
            覆盖
          </button>
        </div>
      )}
      {error && (
        <div role="alert">
          {error}
          {!dirty && (
            <button disabled={busy} onClick={() => void load()}>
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
        onChange={(e) => {
          setDraft(e.target.value)
          setSaved(false)
        }}
      />
    </div>
  )
}
