import { useEffect, useState } from 'react'
import { loadCadScriptVersion, parseCadScriptVersionPath } from './cad-script-versions'

/** File-tree name for a cad_run_script version folder: 「底座·第2版」 instead of its ID. */
export function FileTreeDisplayName({
  path,
  name,
  isDirectory,
}: {
  path: string
  name: string
  isDirectory: boolean
}): React.ReactElement {
  const ref = isDirectory ? parseCadScriptVersionPath(path) : null
  const [label, setLabel] = useState<string | null>(null)

  useEffect(() => {
    if (!ref) return
    let cancelled = false
    void loadCadScriptVersion(ref).then((version) => {
      if (!cancelled) setLabel(version?.label ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [ref?.versionsDir, ref?.id])

  if (!ref || !label) return <span className="file-tree-name">{name}</span>
  return (
    <span className="file-tree-name" title={name}>
      {label}
    </span>
  )
}
