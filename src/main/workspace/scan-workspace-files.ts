import { dirname, join } from 'node:path'
import { legacyJournalNames } from '../../shared/project-affair/project-affair'
import { scanFiles } from '../fs/file-scan'
import type { FileService } from '../fs/file-service'

// Keep the same traversal order, journal exclusion and diagnostics for memory and the task catalog.
export function scanWorkspaceFiles(
  files: FileService,
  root: string,
  matches: (name: string) => boolean,
  warn?: (message: string) => void,
  onDirectory?: (dir: string) => void,
  options?: Parameters<typeof scanFiles>[5],
) {
  const isAffair = (dir: string) => dirname(dir) === join(root, '交办')
  return scanFiles(files, root, matches, warn, onDirectory, options, {
    includeHidden: isAffair,
    skip: (dir, items) =>
      isAffair(dir) && items.some((item) => legacyJournalNames.includes(item.name)),
    preferredRootFolder: '任务',
    warningLabel: '任务列表不完整',
  })
}
