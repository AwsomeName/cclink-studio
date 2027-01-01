import { markConflicts } from './mark-conflicts'
import { scanWorkspaceFiles } from '../workspace/scan-workspace-files'
import { basename, relative, sep } from 'node:path'
import { isHistoryPath, parseHistoryFile } from '../../shared/history/history-file'
import type { FileService } from '../fs/file-service'
import type {
  HistorySnapshotDto as HistorySnapshot,
  HistoryListItemDto as HistoryListItem,
} from '../../shared/ipc/history'
export type { HistorySnapshot }
function toPosix(path: string) {
  return path.split(sep).join('/')
}
export class HistoryReader {
  constructor(private readonly files: FileService) {}
  async read(path: string, root: string): Promise<HistorySnapshot> {
    if (!isHistoryPath(path)) throw new Error('不是能力任务文件（.work.md）')
    const text = await this.files.readTextDocument(path)
    const parsed = parseHistoryFile(text.content)
    return {
      path: text.path,
      relativePath: toPosix(relative(root, text.path)),
      hash: text.hash,
      document: parsed.ok ? parsed.document : null,
      error: parsed.ok ? null : parsed.error,
    }
  }

  /** Every .work.md under the project, bounded and skipping build/VCS folders. */
  async list(root: string, warn?: (message: string) => void): Promise<HistoryListItem[]> {
    const found = await scanWorkspaceFiles(this.files, root, isHistoryPath, warn)
    const items: HistoryListItem[] = []
    for (const path of found) {
      const snapshot = await this.read(path, root).catch((error: unknown) => ({
        path,
        relativePath: toPosix(relative(root, path)),
        hash: '',
        document: null,
        error: { line: null, message: error instanceof Error ? error.message : String(error) },
      }))
      const properties = snapshot.document?.properties
      items.push({
        path: snapshot.path,
        relativePath: snapshot.relativePath,
        title: properties?.title ?? basename(path).replace(/\.work\.md$/i, ''),
        status: properties?.status ?? null,
        ...(properties?.custom
          ? {
              customMode: {
                id: properties.custom.input.mode.id,
                version: properties.custom.input.mode.version,
                name: properties.custom.input.mode.rules.name,
                picked: properties.custom.progress.items.filter((x) => x.picked).length,
              },
            }
          : {}),
        mode: properties?.mode ?? null,
        id: properties?.id ?? null,
        error: snapshot.error?.message ?? null,
      })
    }
    markConflicts(items, (item) => item.id)
    return items
  }
}
