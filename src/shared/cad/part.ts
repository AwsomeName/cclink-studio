import { z } from 'zod'

/**
 * A part (零件) is one directory: `零件.json` at its root plus `版本/`, `参考/`, `输出/`.
 * Versions written before parts existed stay in the workspace's `产品造型/` folder and are
 * grouped by their parent chain; adopting such a group only records it in a manifest.
 */
export const PART_MANIFEST_FILE = '零件.json'
export const PART_VERSIONS_DIR = '版本'
export const PART_REFERENCES_DIR = '参考'
export const PART_OUTPUT_DIR = '输出'
export const PART_DEFAULT_PARENT_DIR = '结构设计'
export const LEGACY_VERSIONS_DIR = '产品造型'
export const UNNAMED_PART = '未命名零件'

const versionId = z.uuid()
export const partName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((name) => !/[\u0000-\u001f/\\:*?"<>|]/.test(name) && name !== '.' && name !== '..', {
    message: '零件名不能包含 / \\ : * ? " < > | 或控制字符',
  })

export const partManifest = z.strictObject({
  version: z.literal(1),
  name: partName,
  currentVersionId: versionId.nullable(),
  createdAt: z.string(),
  /**
   * Versions that still live in the old workspace-level folder. Members are recorded when
   * the chain is adopted, so deleting one version later does not drop its descendants or
   * renumber them.
   */
  legacy: z
    .strictObject({
      versionsDir: z.string().min(1),
      rootId: versionId,
      members: z
        .array(z.strictObject({ id: versionId, generation: z.number().int().min(1) }))
        .max(5000),
    })
    .nullable(),
})
export type PartManifest = z.infer<typeof partManifest>

export type PartVersionKind = 'blender-shape' | 'cad-script'

export interface PartVersion {
  id: string
  parentId: string | null
  kind: PartVersionKind
  generation: number
  /** 「底座·第3版」 */
  label: string
  brief: string
  /** Epoch ms; from the revision when recorded, otherwise the folder's modified time. */
  createdAt: number
  folder: string
  /** Mesh the viewer can open, or null when the version has none. */
  previewPath: string | null
  /** One line of what was measured or verified, e.g. the locked-face deviation. */
  evidence: string | null
}

export type PartVersionIssue =
  | { kind: 'unreadable'; folder: string; reason: string }
  /** A version refers to a parent (or the manifest to a current version) that is gone. */
  | { kind: 'missing'; id: string; referencedBy: 'current' | 'child' }

export interface PartSnapshot {
  dir: string
  name: string
  /** null when the user has not confirmed one yet. */
  currentVersionId: string | null
  /** The confirmed version, or the default suggestion when none is confirmed. */
  suggestedCurrentId: string | null
  /** Newest first. */
  versions: PartVersion[]
  issues: PartVersionIssue[]
}

/** An unadopted chain in the legacy folder, offered so the user can name it as a part. */
export interface LegacyPartGroup {
  versionsDir: string
  rootId: string
  /** Name recorded by cad_run_script versions, if any; otherwise 未命名零件. */
  inferredName: string
  versionCount: number
  latestAt: number
}

export function partVersionLabel(name: string, generation: number): string {
  return `${name}·第${generation}版`
}
