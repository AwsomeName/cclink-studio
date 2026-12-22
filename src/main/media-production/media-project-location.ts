import { readFile, readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  MediaProject,
  MediaProjectLocationInfo,
} from '../../shared/media-production/media-project-types'

/**
 * Where a video project lives (W5a, ADR 0035). A project is a visible folder the user chose in
 * the project, holding `video-project.json`, `素材/` and `成片/`; the folder is the only fact, there
 * is no index. Projects made before W5a still live in the hidden, Git-excluded
 * `.cclink-studio/media-projects/<id>/` and keep working there until the user moves them.
 *
 * Device-local runtime records (render and video-generation task ledgers, render scratch) stay in
 * the hidden folder for every project, so they never enter Git.
 */
export const VIDEO_PROJECT_FILE = 'video-project.json'
export const VIDEO_ASSETS_FOLDER = '素材'
export const VIDEO_OUTPUT_FOLDER = '成片'
export const LEGACY_PROJECTS_DIRECTORY = join('.cclink-studio', 'media-projects')
const LEGACY_PROJECT_FILE = 'project.json'

export const SKIPPED = new Set(['node_modules', 'dist', 'build', 'out', '__pycache__'])
export const MAX_DEPTH = 8
const MAX_DIRECTORIES = 5000

export interface MediaProjectLocation {
  directory: string
  file: string
  assetsDirectory: string
  legacy: boolean
}

export function legacyLocation(workspace: string, projectId: string): MediaProjectLocation {
  const directory = join(workspace, LEGACY_PROJECTS_DIRECTORY, projectId)
  return {
    directory,
    file: join(directory, LEGACY_PROJECT_FILE),
    assetsDirectory: join(directory, 'assets'),
    legacy: true,
  }
}

export function visibleLocation(directory: string): MediaProjectLocation {
  return {
    directory,
    file: join(directory, VIDEO_PROJECT_FILE),
    assetsDirectory: join(directory, VIDEO_ASSETS_FOLDER),
    legacy: false,
  }
}

export function locationInfo(
  workspace: string,
  location: MediaProjectLocation,
): MediaProjectLocationInfo {
  return {
    directory: location.directory,
    relativeDirectory: toPosix(relative(workspace, location.directory)),
    legacy: location.legacy,
  }
}

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

function within(path: string, root: string): boolean {
  const rel = relative(root, path)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/** Relative to the first root containing the path (the project root and its real path). */
function relativeTo(roots: string[], path: string): string {
  const root = roots.find((candidate) => within(path, candidate))
  return root ? toPosix(relative(root, path)) : path
}

function absoluteFrom(workspace: string, path: string): string {
  return isAbsolute(path) ? path : resolve(workspace, ...path.split('/'))
}

/**
 * A visible project is stored with workspace-relative paths, so a clone on another computer (or
 * a copy into another project) opens as-is. In memory every path is absolute, as before.
 */
export function toStored(project: MediaProject, roots: string[], location: MediaProjectLocation) {
  if (location.legacy) return project
  return {
    ...project,
    workspaceRef: { kind: 'local' as const, path: '.' },
    source: { ...project.source, path: relativeTo(roots, project.source.path) },
    assets: project.assets?.map((asset) => ({
      ...asset,
      path: relativeTo(roots, asset.path),
      provenance: { ...asset.provenance, originalPath: undefined },
    })),
  }
}

/** `workspace` is the root as the app names it; relative paths resolve against its real path. */
export function fromStored(
  raw: unknown,
  workspace: string,
  realWorkspace: string,
  location: MediaProjectLocation,
): unknown {
  if (location.legacy || !raw || typeof raw !== 'object') return raw
  const value = raw as Record<string, unknown>
  const source = value.source as { path?: unknown } | undefined
  const assets = Array.isArray(value.assets) ? value.assets : undefined
  return {
    ...value,
    workspaceRef: { kind: 'local', path: workspace },
    source:
      source && typeof source.path === 'string'
        ? { ...source, path: absoluteFrom(realWorkspace, source.path) }
        : source,
    assets: assets?.map((asset) =>
      asset && typeof asset === 'object' && typeof (asset as { path?: unknown }).path === 'string'
        ? { ...asset, path: absoluteFrom(realWorkspace, (asset as { path: string }).path) }
        : asset,
    ),
  }
}

async function readId(file: string): Promise<string | null> {
  try {
    const value = JSON.parse(await readFile(file, 'utf-8')) as { id?: unknown }
    return typeof value.id === 'string' ? value.id : null
  } catch {
    return null
  }
}

/** Finds projects by scanning; caches id → folder per project root, rescanning on a miss. */
export class MediaProjectLocator {
  private readonly cache = new Map<string, Map<string, MediaProjectLocation>>()

  async scan(workspace: string): Promise<Map<string, MediaProjectLocation>> {
    const found = new Map<string, MediaProjectLocation>()
    let visited = 0
    const walk = async (directory: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH || visited >= MAX_DIRECTORIES) return
      visited++
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
      if (entries.some((entry) => entry.isFile() && entry.name === VIDEO_PROJECT_FILE)) {
        const location = visibleLocation(directory)
        const id = await readId(location.file)
        if (id && !found.has(id)) found.set(id, location)
        return // A project folder does not contain other projects.
      }
      for (const entry of entries)
        if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.has(entry.name))
          await walk(join(directory, entry.name), depth + 1)
    }
    await walk(workspace, 0)
    const legacyRoot = join(workspace, LEGACY_PROJECTS_DIRECTORY)
    for (const entry of await readdir(legacyRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || found.has(entry.name)) continue
      const location = legacyLocation(workspace, entry.name)
      if ((await stat(location.file).catch(() => null))?.isFile()) found.set(entry.name, location)
    }
    this.cache.set(workspace, found)
    return found
  }

  async locate(workspace: string, projectId: string): Promise<MediaProjectLocation | null> {
    const cached = this.cache.get(workspace)?.get(projectId)
    if (cached && (await stat(cached.file).catch(() => null))?.isFile()) return cached
    return (await this.scan(workspace)).get(projectId) ?? null
  }

  remember(workspace: string, projectId: string, location: MediaProjectLocation): void {
    const map = this.cache.get(workspace) ?? new Map<string, MediaProjectLocation>()
    map.set(projectId, location)
    this.cache.set(workspace, map)
  }
}
