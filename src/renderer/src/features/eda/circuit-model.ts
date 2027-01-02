import type { JlcPart, KicadExportResult } from '@shared/kicad-preview'
import type { FsDirEntry } from '@shared/ipc/fs'
export type CircuitPanel =
  | {
      kind: 'export'
      mode: 'regular' | 'jlc'
      result?: KicadExportResult
      busy?: boolean
      error?: string
    }
  | {
      kind: 'fill'
      board: string
      parts: JlcPart[]
      version: string
      applied?: number
      chosen?: string[]
      number?: string
    }

export function boardStem(path: string) {
  return path.replace(/\.kicad_(sch|pcb|pro)$/i, '')
}

type Board = { stem: string; pcb?: string; sch?: string; pro?: string }
export function circuitEntries(
  entries: Pick<FsDirEntry, 'name' | 'type' | 'path' | 'symbolicLink'>[],
) {
  const boards = new Map<string, Board>(),
    folders: string[] = []
  for (const entry of entries) {
    if (entry.symbolicLink || entry.name.startsWith('.') || entry.name.startsWith('~')) continue
    if (entry.type === 'directory') {
      if (
        !/^(node_modules|vendor|dist|build|target|out|backup|backups)$|-生产文件-|-backups$/i.test(
          entry.name,
        )
      )
        folders.push(entry.path)
      continue
    }
    const kind = entry.name.toLowerCase().match(/\.kicad_(sch|pcb|pro)$/)?.[1]
    if (kind !== 'sch' && kind !== 'pcb' && kind !== 'pro') continue
    const stem = boardStem(entry.path)
    boards.set(stem, { ...boards.get(stem), stem, [kind]: entry.path })
  }
  return { boards: [...boards.values()], folders }
}

export function groupParts(parts: JlcPart[]) {
  const groups = new Map<string, JlcPart[]>()
  for (const p of [...parts].sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }))) {
    const key = JSON.stringify([
      p.sheet,
      p.value,
      p.footprint,
      p.spec,
      p.value && p.footprint ? '' : p.ref,
    ])
    const group = groups.get(key) ?? []
    group.push(p)
    groups.set(key, group)
  }
  return [...groups.values()]
}
