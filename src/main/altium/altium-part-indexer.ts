import { dirname, extname, isAbsolute, parse, resolve } from 'node:path'
import { ALTIUM_MAX_FILE_BYTES } from '../../shared/altium-preview'
import {
  ALTIUM_INDEX_CACHE_LIMIT,
  ALTIUM_INDEX_MAX_DEPTH,
  ALTIUM_INDEX_MAX_FILES,
  type AltiumIndexPartsRequest,
  type AltiumIndexPartsResponse,
  type AltiumIndexSkipReason,
  type AltiumIndexSkippedEntry,
  type AltiumIndexedDocument,
} from '../../shared/ipc/altium'
import type { FsDirEntry, FsFileStat } from '../../shared/ipc/fs'
import type { ParsedAltiumPartIndex } from './altium-part-index-parser'
import { indexAltiumPartsInWorker } from './altium-preview'

const IGNORED_DIRECTORY_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
])
const MAX_PROJECTS_PER_SCAN = 8
const MAX_CACHED_PROJECTS = 32

export interface AltiumPartIndexFileAccess {
  getCurrentAccessRoot: () => string | null
  stat: (filePath: string) => Promise<FsFileStat>
  readDir: (
    dirPath: string,
    options?: { showHiddenFiles?: boolean },
  ) => Promise<Array<Pick<FsDirEntry, 'name' | 'path' | 'type' | 'extension' | 'symbolicLink'>>>
  readAuthorizedAltiumBytes: (filePath: string) => Promise<{
    path: string
    fileName: string
    buffer: Buffer
    mtimeMs: number
    size: number
  }>
}

interface CachedDrawingEntry {
  mtimeMs: number
  size: number
  document: Omit<AltiumIndexedDocument, 'projectPath' | 'projectOrder'>
}

interface CachedProjectEntry {
  mtimeMs: number
  size: number
  references: string[]
}

interface CandidateDrawingFile {
  path: string
  ext: '.schdoc' | '.pcbdoc'
  depth: number
  projectPath?: string
  projectOrder?: number
}

function classifyAccessError(error: unknown): AltiumIndexSkipReason {
  const message = error instanceof Error ? error.message : String(error)
  if (/OUTSIDE_WORKSPACE|LINK_AUTH_REQUIRED|LINK_CYCLE|STALE_WORKSPACE/i.test(message)) {
    return 'outside-workspace'
  }
  if (/ENOENT|不存在|missing/i.test(message)) return 'missing'
  if (/32\s*MB|超过.*大小限制/i.test(message)) return 'too-large'
  return 'missing'
}

export class AltiumPartIndexer {
  private readonly drawingCache = new Map<string, CachedDrawingEntry>()
  private readonly projectCache = new Map<string, CachedProjectEntry>()
  private readonly parseInWorker: (input: {
    bytes: Uint8Array
    fileName: string
    path: string
  }) => Promise<ParsedAltiumPartIndex>

  constructor(
    parseInWorker: (input: {
      bytes: Uint8Array
      fileName: string
      path: string
    }) => Promise<ParsedAltiumPartIndex> = indexAltiumPartsInWorker,
  ) {
    this.parseInWorker = parseInWorker
  }

  clearCache(): void {
    this.drawingCache.clear()
    this.projectCache.clear()
  }

  get cacheSize(): number {
    return this.drawingCache.size
  }

  async indexParts(
    files: AltiumPartIndexFileAccess,
    request: AltiumIndexPartsRequest,
  ): Promise<AltiumIndexPartsResponse> {
    const initialRoot = files.getCurrentAccessRoot()
    const ensureSameWorkspace = (): void => {
      const current = files.getCurrentAccessRoot()
      if (initialRoot !== current) {
        throw new Error('STALE_WORKSPACE: Altium 器件索引期间工作空间已切换')
      }
    }

    const skipped: AltiumIndexSkippedEntry[] = []
    const recordSkip = (path: string, reason: AltiumIndexSkipReason): void => {
      if (skipped.length >= 256) return
      if (skipped.some((item) => item.path === path)) return
      skipped.push({ path, reason })
    }

    const discoveredProjects: Array<{ path: string; depth: number }> = []
    const discoveredDrawings = new Map<string, CandidateDrawingFile>()
    const visitedDirs = new Set<string>()

    const registerDrawing = (candidate: CandidateDrawingFile): void => {
      const existing = discoveredDrawings.get(candidate.path)
      if (!existing) {
        discoveredDrawings.set(candidate.path, candidate)
        return
      }
      // Project reference metadata enriches an already-discovered file without duplicating it.
      if (existing.projectOrder === undefined && candidate.projectOrder !== undefined) {
        discoveredDrawings.set(candidate.path, {
          ...existing,
          projectPath: candidate.projectPath,
          projectOrder: candidate.projectOrder,
        })
      }
    }

    for (const rawRoot of request.roots) {
      ensureSameWorkspace()
      let rootStat: FsFileStat
      try {
        rootStat = await files.stat(rawRoot)
      } catch (error) {
        recordSkip(rawRoot, classifyAccessError(error))
        continue
      }

      if (rootStat.type === 'file') {
        const ext = extname(rootStat.path).toLowerCase()
        if (ext === '.prjpcb') {
          if (discoveredProjects.length < MAX_PROJECTS_PER_SCAN) {
            discoveredProjects.push({ path: rootStat.path, depth: 0 })
          }
        } else if (ext === '.schdoc' || ext === '.pcbdoc') {
          registerDrawing({ path: rootStat.path, ext, depth: 0 })
        } else {
          recordSkip(rootStat.path, 'unsupported')
        }
        continue
      }

      // Breadth-first directory walk bounded by ALTIUM_INDEX_MAX_DEPTH (depth <= 2).
      const queue: Array<{ path: string; depth: number }> = [{ path: rootStat.path, depth: 0 }]
      while (queue.length > 0) {
        ensureSameWorkspace()
        const current = queue.shift()!
        if (visitedDirs.has(current.path)) continue
        visitedDirs.add(current.path)

        let entries: Array<
          Pick<FsDirEntry, 'name' | 'path' | 'type' | 'extension' | 'symbolicLink'>
        >
        try {
          entries = await files.readDir(current.path, { showHiddenFiles: false })
        } catch (error) {
          recordSkip(current.path, classifyAccessError(error))
          continue
        }

        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue
          // Never follow nested symlinks during background folder discovery.
          if (entry.symbolicLink) continue
          if (entry.type === 'directory') {
            if (
              current.depth < ALTIUM_INDEX_MAX_DEPTH &&
              !IGNORED_DIRECTORY_NAMES.has(entry.name)
            ) {
              queue.push({ path: entry.path, depth: current.depth + 1 })
            }
            continue
          }
          const ext = (entry.extension ?? extname(entry.name)).toLowerCase()
          if (ext === '.prjpcb') {
            if (discoveredProjects.length < MAX_PROJECTS_PER_SCAN) {
              discoveredProjects.push({ path: entry.path, depth: current.depth })
            }
          } else if (ext === '.schdoc' || ext === '.pcbdoc') {
            registerDrawing({ path: entry.path, ext, depth: current.depth })
          }
        }
      }
    }

    // Resolve .PrjPcb references first so active project sheets take priority over backup folders.
    discoveredProjects.sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path))
    for (const project of discoveredProjects) {
      ensureSameWorkspace()
      const references = await this.readProjectReferences(
        files,
        project.path,
        Boolean(request.forceRefresh),
        recordSkip,
      )
      if (!references) continue
      let order = 0
      for (const rawRef of references) {
        const normalized = rawRef.replace(/\\/g, '/').trim()
        if (
          !normalized ||
          normalized.includes('\0') ||
          isAbsolute(normalized) ||
          /^[a-z]:/i.test(normalized)
        ) {
          continue
        }
        const resolvedTarget = resolve(dirname(project.path), normalized)
        const ext = extname(resolvedTarget).toLowerCase()
        if (ext !== '.schdoc' && ext !== '.pcbdoc') continue
        try {
          const targetStat = await files.stat(resolvedTarget)
          if (targetStat.type !== 'file') continue
          registerDrawing({
            path: targetStat.path,
            ext,
            depth: project.depth,
            projectPath: project.path,
            projectOrder: order++,
          })
        } catch (error) {
          recordSkip(resolvedTarget, classifyAccessError(error))
        }
      }
    }

    const orderedCandidates = [...discoveredDrawings.values()].sort((a, b) => {
      const aInProject = a.projectOrder !== undefined ? 0 : 1
      const bInProject = b.projectOrder !== undefined ? 0 : 1
      if (aInProject !== bInProject) return aInProject - bInProject
      const aKindRank = a.ext === '.schdoc' ? 0 : 1
      const bKindRank = b.ext === '.schdoc' ? 0 : 1
      if (aKindRank !== bKindRank) return aKindRank - bKindRank
      if (a.projectOrder !== undefined && b.projectOrder !== undefined) {
        if (a.projectPath === b.projectPath && a.projectOrder !== b.projectOrder) {
          return a.projectOrder - b.projectOrder
        }
      }
      if (a.depth !== b.depth) return a.depth - b.depth
      return a.path.localeCompare(b.path)
    })

    const selected = orderedCandidates.slice(0, ALTIUM_INDEX_MAX_FILES)
    for (const extra of orderedCandidates.slice(ALTIUM_INDEX_MAX_FILES)) {
      recordSkip(extra.path, 'limit-reached')
    }

    const documents: AltiumIndexedDocument[] = []
    for (const candidate of selected) {
      ensureSameWorkspace()
      const indexed = await this.readOrIndexDrawing(
        files,
        candidate,
        Boolean(request.forceRefresh),
        recordSkip,
      )
      ensureSameWorkspace()
      if (indexed) documents.push(indexed)
    }

    return { documents, skipped }
  }

  private async readProjectReferences(
    files: AltiumPartIndexFileAccess,
    projectPath: string,
    forceRefresh: boolean,
    recordSkip: (path: string, reason: AltiumIndexSkipReason) => void,
  ): Promise<string[] | null> {
    let fileStat: FsFileStat
    try {
      fileStat = await files.stat(projectPath)
    } catch (error) {
      recordSkip(projectPath, classifyAccessError(error))
      return null
    }
    if (fileStat.size > ALTIUM_MAX_FILE_BYTES) {
      recordSkip(projectPath, 'too-large')
      return null
    }

    if (!forceRefresh) {
      const cached = this.projectCache.get(fileStat.path)
      if (cached && cached.mtimeMs === fileStat.modifiedAt && cached.size === fileStat.size) {
        this.projectCache.delete(fileStat.path)
        this.projectCache.set(fileStat.path, cached)
        return cached.references
      }
    }

    try {
      const read = await files.readAuthorizedAltiumBytes(fileStat.path)
      const parsed = await this.parseInWorker({
        bytes: read.buffer,
        fileName: read.fileName,
        path: read.path,
      })
      if (parsed.kind !== 'project-references') {
        recordSkip(read.path, 'parse-failed')
        return null
      }
      this.rememberProject(read.path, {
        mtimeMs: read.mtimeMs,
        size: read.size,
        references: parsed.references,
      })
      return parsed.references
    } catch (error) {
      const reason = classifyAccessError(error)
      recordSkip(
        fileStat.path,
        reason === 'outside-workspace' || reason === 'too-large' ? reason : 'parse-failed',
      )
      return null
    }
  }

  private async readOrIndexDrawing(
    files: AltiumPartIndexFileAccess,
    candidate: CandidateDrawingFile,
    forceRefresh: boolean,
    recordSkip: (path: string, reason: AltiumIndexSkipReason) => void,
  ): Promise<AltiumIndexedDocument | null> {
    let fileStat: FsFileStat
    try {
      fileStat = await files.stat(candidate.path)
    } catch (error) {
      this.drawingCache.delete(candidate.path)
      recordSkip(candidate.path, classifyAccessError(error))
      return null
    }
    if (fileStat.type !== 'file') {
      recordSkip(candidate.path, 'unsupported')
      return null
    }
    if (fileStat.size > ALTIUM_MAX_FILE_BYTES) {
      recordSkip(fileStat.path, 'too-large')
      return null
    }

    if (!forceRefresh) {
      const cached = this.drawingCache.get(fileStat.path)
      if (cached && cached.mtimeMs === fileStat.modifiedAt && cached.size === fileStat.size) {
        // Refresh LRU order on hit.
        this.drawingCache.delete(fileStat.path)
        this.drawingCache.set(fileStat.path, cached)
        return {
          ...cached.document,
          ...(candidate.projectPath ? { projectPath: candidate.projectPath } : {}),
          ...(candidate.projectOrder !== undefined ? { projectOrder: candidate.projectOrder } : {}),
        }
      }
    }

    try {
      const read = await files.readAuthorizedAltiumBytes(fileStat.path)
      const parsed = await this.parseInWorker({
        bytes: read.buffer,
        fileName: read.fileName || parse(read.path).base,
        path: read.path,
      })
      // Re-verify authorization after async worker completes.
      await files.stat(read.path)
      if (parsed.kind !== 'drawing-parts') {
        recordSkip(read.path, 'parse-failed')
        return null
      }
      const baseDoc: Omit<AltiumIndexedDocument, 'projectPath' | 'projectOrder'> = {
        path: read.path,
        fileName: read.fileName || parse(read.path).base,
        documentKind: parsed.documentKind,
        mtimeMs: read.mtimeMs,
        size: read.size,
        parts: parsed.parts,
        pinNames: parsed.pinNames,
      }
      this.rememberDrawing(read.path, {
        mtimeMs: read.mtimeMs,
        size: read.size,
        document: baseDoc,
      })
      return {
        ...baseDoc,
        ...(candidate.projectPath ? { projectPath: candidate.projectPath } : {}),
        ...(candidate.projectOrder !== undefined ? { projectOrder: candidate.projectOrder } : {}),
      }
    } catch (error) {
      const reason = classifyAccessError(error)
      recordSkip(
        fileStat.path,
        reason === 'outside-workspace' || reason === 'too-large' ? reason : 'parse-failed',
      )
      return null
    }
  }

  private rememberDrawing(path: string, entry: CachedDrawingEntry): void {
    this.drawingCache.delete(path)
    this.drawingCache.set(path, entry)
    while (this.drawingCache.size > ALTIUM_INDEX_CACHE_LIMIT) {
      const oldest = this.drawingCache.keys().next().value
      if (oldest === undefined) break
      this.drawingCache.delete(oldest)
    }
  }

  private rememberProject(path: string, entry: CachedProjectEntry): void {
    this.projectCache.delete(path)
    this.projectCache.set(path, entry)
    while (this.projectCache.size > MAX_CACHED_PROJECTS) {
      const oldest = this.projectCache.keys().next().value
      if (oldest === undefined) break
      this.projectCache.delete(oldest)
    }
  }
}
