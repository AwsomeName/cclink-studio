import { basename, dirname, join } from 'node:path'
import { cadScriptRevision, CAD_SCRIPT_REVISION_KIND } from '../../../shared/cad/cad-script'
import { shapeRevision } from '../../../shared/cad/product-shape'
import {
  LEGACY_VERSIONS_DIR,
  PART_DEFAULT_PARENT_DIR,
  PART_MANIFEST_FILE,
  PART_OUTPUT_DIR,
  PART_REFERENCES_DIR,
  PART_VERSIONS_DIR,
  UNNAMED_PART,
  partManifest,
  partName,
  partVersionLabel,
  type LegacyPartGroup,
  type PartManifest,
  type PartSnapshot,
  type PartVersion,
  type PartVersionIssue,
} from '../../../shared/cad/part'
import type { FileService } from '../../fs/file-service'

/** A revision as read from disk, before it is named after a part. */
interface RawVersion {
  id: string
  parentId: string | null
  kind: PartVersion['kind']
  /** Recorded by cad_run_script; Blender shapes get theirs from the chain. */
  storedGeneration: number | null
  storedPartName: string | null
  brief: string
  createdAt: number
  folder: string
  previewPath: string | null
  evidence: string | null
}

interface ScanResult {
  versions: Map<string, RawVersion>
  unreadable: { folder: string; reason: string }[]
  /** Source version ids that have an exported engineering output. */
  withOutput: Set<string>
}

const MAX_CHAIN = 200

function decode(result: { content: string; encoding: string }): string {
  return result.encoding === 'base64'
    ? Buffer.from(result.content, 'base64').toString('utf8')
    : result.content
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The single owner of part facts. Everything it reports is read from the part directory
 * (and, for adopted older versions, the workspace's 产品造型 folder); it keeps no cache.
 */
export class PartService {
  constructor(private readonly files: FileService) {}

  private async readJson(path: string): Promise<unknown> {
    return JSON.parse(decode(await this.files.readFile(path)))
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await this.files.stat(path)
      return true
    } catch {
      return false
    }
  }

  private async readVersion(folder: string): Promise<RawVersion | 'output' | Error> {
    const revisionPath = join(folder, 'revision.json')
    let json: unknown
    try {
      json = await this.readJson(revisionPath)
    } catch (error) {
      // FreeCAD shell outputs are folders with a check.json receipt and no revision.
      if (await this.exists(join(folder, 'check.json'))) return 'output'
      return new Error(
        (error as NodeJS.ErrnoException).code === 'ENOENT' || message(error).includes('ENOENT')
          ? '缺少 revision.json'
          : '版本记录无法解析：' + message(error),
      )
    }
    const modified = await this.files
      .stat(folder)
      .then((stat) => stat.modifiedAt)
      .catch(() => 0)
    const id = basename(folder).toLowerCase()
    if ((json as { kind?: unknown })?.kind === CAD_SCRIPT_REVISION_KIND) {
      const parsed = cadScriptRevision.safeParse(json)
      if (!parsed.success) return new Error('脚本版本记录格式不对')
      const revision = parsed.data
      if (revision.id !== id) return new Error('文件夹名和版本 ID 不一致')
      const size = revision.measurements.bounds.size
      const createdAt = Date.parse(revision.createdAt)
      return {
        id,
        parentId: revision.parentId,
        kind: 'cad-script',
        storedGeneration: revision.generation,
        storedPartName: revision.partName,
        brief: revision.brief,
        createdAt: Number.isFinite(createdAt) ? createdAt : modified,
        folder,
        previewPath: join(folder, 'model.stl'),
        evidence: `实测 ${[size.x, size.y, size.z].map((v) => +v.toFixed(2)).join(' × ')} mm`,
      }
    }
    const parsed = shapeRevision.safeParse(json)
    if (!parsed.success) return new Error('造型版本记录格式不对')
    const revision = parsed.data
    if (revision.id !== id) return new Error('文件夹名和版本 ID 不一致')
    return {
      id,
      parentId: revision.parentId,
      kind: 'blender-shape',
      storedGeneration: null,
      storedPartName: null,
      brief: revision.brief,
      createdAt: modified,
      folder,
      previewPath: join(folder, 'shape.glb'),
      evidence:
        revision.lockedFaceDeviationMm === null
          ? `高 ${revision.heightMm} mm`
          : `锁定面偏差 ${revision.lockedFaceDeviationMm} mm`,
    }
  }

  private async scan(dir: string): Promise<ScanResult> {
    const result: ScanResult = { versions: new Map(), unreadable: [], withOutput: new Set() }
    const entries = await this.files.readDir(dir).catch(() => [])
    for (const entry of entries) {
      // `.building-*` folders are versions still being published.
      if (entry.type !== 'directory' || entry.name.startsWith('.')) continue
      const version = await this.readVersion(entry.path)
      if (version === 'output') {
        const receipt = (await this.readJson(join(entry.path, 'check.json')).catch(() => null)) as {
          sourceId?: unknown
        } | null
        if (typeof receipt?.sourceId === 'string') result.withOutput.add(receipt.sourceId)
      } else if (version instanceof Error) {
        result.unreadable.push({ folder: entry.path, reason: version.message })
      } else {
        result.versions.set(version.id, version)
      }
    }
    return result
  }

  /** Chain root of a version within the scanned set (stops at a missing parent). */
  private static rootOf(id: string, versions: Map<string, RawVersion>): string {
    let current = id
    for (let i = 0; i < MAX_CHAIN; i++) {
      const parent = versions.get(current)?.parentId
      if (!parent || !versions.has(parent)) return current
      current = parent
    }
    return current
  }

  private static depthOf(id: string, versions: Map<string, RawVersion>): number {
    let depth = 1
    let current = versions.get(id)?.parentId ?? null
    while (current && versions.has(current) && depth < MAX_CHAIN) {
      depth++
      current = versions.get(current)!.parentId
    }
    return depth
  }

  private async readManifest(dir: string): Promise<PartManifest> {
    const json = await this.readJson(join(dir, PART_MANIFEST_FILE)).catch((error) => {
      throw new Error(`读不到 ${PART_MANIFEST_FILE}：${message(error)}`)
    })
    const parsed = partManifest.safeParse(json)
    if (!parsed.success) throw new Error(`${PART_MANIFEST_FILE} 格式不对，请勿手动修改`)
    return parsed.data
  }

  private async writeManifest(dir: string, manifest: PartManifest): Promise<void> {
    await this.files.writeFile(
      join(dir, PART_MANIFEST_FILE),
      JSON.stringify(partManifest.parse(manifest), null, 2) + '\n',
    )
  }

  async getPart(dir: string): Promise<PartSnapshot> {
    const manifest = await this.readManifest(dir)
    const own = await this.scan(join(dir, PART_VERSIONS_DIR))
    const outputs = await this.scan(join(dir, PART_OUTPUT_DIR))
    const versions = new Map(own.versions)
    const withOutput = new Set([...own.withOutput, ...outputs.withOutput])
    const unreadable = [...own.unreadable]

    const legacyGenerations = new Map(
      (manifest.legacy?.members ?? []).map((member) => [member.id, member.generation]),
    )
    if (manifest.legacy) {
      const legacy = await this.scan(manifest.legacy.versionsDir)
      for (const sourceId of legacy.withOutput) withOutput.add(sourceId)
      for (const [id, version] of legacy.versions) {
        if (legacyGenerations.has(id) && !versions.has(id)) versions.set(id, version)
      }
    }

    const issues: PartVersionIssue[] = unreadable.map((item) => ({ kind: 'unreadable', ...item }))
    const missingParents = new Set<string>()
    for (const version of versions.values()) {
      if (version.parentId && !versions.has(version.parentId)) missingParents.add(version.parentId)
    }
    // A legacy chain root's parent is outside the part by definition; only report gaps.
    for (const id of missingParents) {
      const children = [...versions.values()].filter((v) => v.parentId === id)
      if (manifest.legacy && children.every((v) => v.id === manifest.legacy!.rootId)) continue
      issues.push({ kind: 'missing', id, referencedBy: 'child' })
    }
    const currentVersionId =
      manifest.currentVersionId && versions.has(manifest.currentVersionId)
        ? manifest.currentVersionId
        : null
    if (manifest.currentVersionId && !currentVersionId)
      issues.push({ kind: 'missing', id: manifest.currentVersionId, referencedBy: 'current' })

    const list: PartVersion[] = [...versions.values()]
      .map((raw) => {
        const generation =
          raw.storedGeneration ??
          legacyGenerations.get(raw.id) ??
          PartService.depthOf(raw.id, versions)
        return {
          id: raw.id,
          parentId: raw.parentId,
          kind: raw.kind,
          generation,
          label: partVersionLabel(manifest.name, generation),
          brief: raw.brief,
          createdAt: raw.createdAt,
          folder: raw.folder,
          previewPath: raw.previewPath,
          evidence: raw.evidence,
        }
      })
      .sort((a, b) => b.createdAt - a.createdAt || b.generation - a.generation)

    const suggestedCurrentId =
      currentVersionId ?? list.find((v) => withOutput.has(v.id))?.id ?? list[0]?.id ?? null

    return {
      dir,
      name: manifest.name,
      currentVersionId,
      suggestedCurrentId,
      versions: list,
      issues,
    }
  }

  async setCurrentVersion(dir: string, versionId: string): Promise<PartSnapshot> {
    const manifest = await this.readManifest(dir)
    const snapshot = await this.getPart(dir)
    if (!snapshot.versions.some((v) => v.id === versionId))
      throw new Error('这个版本不在当前零件里，或已经不存在')
    await this.writeManifest(dir, { ...manifest, currentVersionId: versionId })
    return this.getPart(dir)
  }

  private async createManifest(
    dir: string,
    name: string,
    legacy: PartManifest['legacy'],
  ): Promise<PartSnapshot> {
    const parsedName = partName.parse(name)
    if (await this.exists(dir)) throw new Error('目标位置已存在同名文件夹，请换一个名字或位置')
    await this.files.mkdir(dir)
    for (const sub of [PART_VERSIONS_DIR, PART_REFERENCES_DIR, PART_OUTPUT_DIR])
      await this.files.mkdir(join(dir, sub))
    await this.writeManifest(dir, {
      version: 1,
      name: parsedName,
      currentVersionId: null,
      createdAt: new Date().toISOString(),
      legacy,
    })
    return this.getPart(dir)
  }

  /** Creates `<workspace>/结构设计/<name>/` (or `dir` when given) with an empty manifest. */
  async createPart(input: { workspaceRoot: string; name: string; dir?: string }) {
    const name = partName.parse(input.name)
    return this.createManifest(
      input.dir ?? join(input.workspaceRoot, PART_DEFAULT_PARENT_DIR, name),
      name,
      null,
    )
  }

  /**
   * Parts under `<workspace>/结构设计/`. A part created elsewhere is still opened by its
   * directory, but is not listed here.
   */
  async listParts(workspaceRoot: string): Promise<{ dir: string; manifest: PartManifest }[]> {
    const parent = join(workspaceRoot, PART_DEFAULT_PARENT_DIR)
    const entries = await this.files.readDir(parent).catch(() => [])
    const parts: { dir: string; manifest: PartManifest }[] = []
    for (const entry of entries) {
      if (entry.type !== 'directory' || entry.name.startsWith('.')) continue
      const manifest = await this.readManifest(entry.path).catch(() => null)
      if (manifest) parts.push({ dir: entry.path, manifest })
    }
    return parts
  }

  /** Unadopted chains in `<workspace>/产品造型/`, keyed by chain root. */
  private async legacyChains(workspaceRoot: string) {
    const versionsDir = join(workspaceRoot, LEGACY_VERSIONS_DIR)
    const { versions } = await this.scan(versionsDir)
    const adopted = new Set(
      (await this.listParts(workspaceRoot)).flatMap(
        (part) => part.manifest.legacy?.members.map((member) => member.id) ?? [],
      ),
    )
    const groups = new Map<string, RawVersion[]>()
    for (const id of versions.keys()) {
      const root = PartService.rootOf(id, versions)
      if (adopted.has(id) || adopted.has(root)) continue
      groups.set(root, [...(groups.get(root) ?? []), versions.get(id)!])
    }
    return { versionsDir, versions, groups }
  }

  /** Chains in `<workspace>/产品造型/` that no listed part has adopted yet. */
  async listLegacyGroups(workspaceRoot: string): Promise<LegacyPartGroup[]> {
    const { versionsDir, groups } = await this.legacyChains(workspaceRoot)
    return [...groups.entries()]
      .map(([rootId, members]) => {
        const named = [...members]
          .sort((a, b) => b.createdAt - a.createdAt)
          .find((m) => m.storedPartName)
        return {
          versionsDir,
          rootId,
          inferredName: named?.storedPartName ?? UNNAMED_PART,
          versionCount: members.length,
          latestAt: Math.max(...members.map((m) => m.createdAt)),
        }
      })
      .sort((a, b) => b.latestAt - a.latestAt)
  }

  /**
   * Names an old chain as a part. Writes only the new part's manifest, which records the
   * chain's members and their numbering; the old version folders are read in place.
   */
  async adoptLegacyGroup(input: {
    workspaceRoot: string
    rootId: string
    name: string
    dir?: string
  }): Promise<PartSnapshot> {
    const { versionsDir, versions, groups } = await this.legacyChains(input.workspaceRoot)
    const chain = groups.get(input.rootId)
    if (!chain) throw new Error('找不到这组旧版本，可能已被归入其他零件或已删除')
    const name = partName.parse(input.name)
    const dir = input.dir ?? join(input.workspaceRoot, PART_DEFAULT_PARENT_DIR, name)
    if (dirname(dir) === versionsDir) throw new Error('零件不能建在旧版本文件夹里')
    return this.createManifest(dir, name, {
      versionsDir,
      rootId: input.rootId,
      members: chain.map((version) => ({
        id: version.id,
        generation: version.storedGeneration ?? PartService.depthOf(version.id, versions),
      })),
    })
  }
}
