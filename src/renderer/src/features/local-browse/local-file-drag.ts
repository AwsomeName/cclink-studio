// Only the trusted, live drag can supply a filesystem path. No text/plain fallback into remote inputs.
const type = 'application/x-cclink-folder-entry'
let drag: { token: string; path: string } | undefined

export function beginLocalFileDrag(data: DataTransfer, path: string) {
  const current = { token: crypto.randomUUID(), path }
  drag = current
  data.effectAllowed = 'copy'
  data.setData(type, current.token)
  const clear = () => {
    if (drag === current) drag = undefined
    window.removeEventListener('dragend', clear)
    window.removeEventListener('drop', clear)
  }
  window.addEventListener('dragend', clear)
  window.addEventListener('drop', clear)
}

export function hasLocalFileDrag(data: DataTransfer | null) {
  return !!drag && !!data?.types.includes(type)
}

export function droppedLocalFile(data: DataTransfer | null) {
  if (!drag || data?.getData(type) !== drag.token) return
  const path = drag.path
  drag = undefined
  return path
}
