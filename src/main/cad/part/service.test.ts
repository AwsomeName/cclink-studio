import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from '../../fs/file-service'
import { cadScriptRevision } from '../../../shared/cad/cad-script'
import { shapeRevision } from '../../../shared/cad/product-shape'
import { PartService } from './service'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

const HASH = 'a'.repeat(64)
const SQUARE = [
  [0, 0],
  [60, 0],
  [60, 40],
  [0, 40],
]

async function writeShape(
  dir: string,
  input: { id?: string; parentId?: string | null; brief?: string; at?: number } = {},
) {
  const id = input.id ?? randomUUID()
  const parentId = input.parentId ?? null
  const revision = shapeRevision.parse({
    id,
    parentId,
    brief: input.brief ?? '直壁底座',
    points: parentId
      ? [
          [0, 0],
          [60, 0],
          [66, 40],
          [0, 40],
        ]
      : SQUARE,
    heightMm: 20,
    backend: 'Blender 4.2',
    blendHash: HASH,
    parentBlendHash: parentId ? HASH : null,
    lockedEdge: parentId ? 0 : null,
    targetVertex: parentId ? 2 : null,
    lockedFaceDeviationMm: parentId ? 0.0003 : null,
    targetBeforeMm: parentId ? [60, 40] : null,
    targetAfterMm: parentId ? [66, 40] : null,
  })
  const folder = join(dir, id)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'revision.json'), JSON.stringify(revision))
  if (input.at) await utimes(folder, input.at / 1000, input.at / 1000)
  return id
}

async function writeScript(
  dir: string,
  input: { parentId?: string | null; partName: string; generation: number; at: string },
) {
  const id = randomUUID()
  const revision = cadScriptRevision.parse({
    kind: 'cad-script-revision',
    id,
    parentId: input.parentId ?? null,
    partName: input.partName,
    generation: input.generation,
    brief: '盒子',
    codeHash: HASH,
    base: null,
    engine: 'replicad 1.2.1',
    createdAt: input.at,
    measurements: {
      bounds: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 60, y: 40, z: 20 },
        size: { x: 60, y: 40, z: 20 },
      },
      volumeMm3: 48000,
      surfaceAreaMm2: 8800,
      solidCount: 1,
      faceCount: 6,
      valid: true,
    },
  })
  await mkdir(join(dir, id), { recursive: true })
  await writeFile(join(dir, id, 'revision.json'), JSON.stringify(revision))
  return id
}

describe('PartService', () => {
  let root: string
  let files: FileService
  let parts: PartService
  const access = <T>(operation: () => Promise<T>) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, operation)

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-part-'))
    profile.path = root
    files = new FileService({ getActiveWorkspace: () => root })
    parts = new PartService(files)
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('creates a part directory and lists its versions newest first with part labels', async () => {
    const created = await access(() => parts.createPart({ workspaceRoot: root, name: '底座' }))
    expect(created.dir).toBe(join(root, '结构设计', '底座'))
    expect(created.versions).toEqual([])
    expect(created.suggestedCurrentId).toBeNull()

    const versions = join(created.dir, '版本')
    const v1 = await writeShape(versions, { at: Date.parse('2026-11-28T10:00:00Z') })
    const v2 = await writeShape(versions, {
      parentId: v1,
      brief: '右上角外移 6 mm',
      at: Date.parse('2026-11-29T10:00:00Z'),
    })
    await mkdir(join(versions, '.building-' + randomUUID()))

    const part = await access(() => parts.getPart(created.dir))
    expect(part.versions.map((v) => [v.id, v.label, v.parentId])).toEqual([
      [v2, '底座·第2版', v1],
      [v1, '底座·第1版', null],
    ])
    expect(part.versions[0].evidence).toBe('锁定面偏差 0.0003 mm')
    expect(part.versions[0].previewPath).toBe(join(versions, v2, 'shape.glb'))
    expect(part.issues).toEqual([])
    expect(part.currentVersionId).toBeNull()
    expect(part.suggestedCurrentId).toBe(v2)
  })

  it('keeps the confirmed current version across reads and rejects foreign ids', async () => {
    const { dir } = await access(() => parts.createPart({ workspaceRoot: root, name: '底座' }))
    const v1 = await writeShape(join(dir, '版本'), { at: Date.parse('2026-11-28T10:00:00Z') })
    await writeShape(join(dir, '版本'), { parentId: v1, at: Date.parse('2026-11-29T10:00:00Z') })

    const updated = await access(() => parts.setCurrentVersion(dir, v1))
    expect(updated.currentVersionId).toBe(v1)
    expect(updated.suggestedCurrentId).toBe(v1)
    const manifest = JSON.parse(await readFile(join(dir, '零件.json'), 'utf8'))
    expect(manifest.currentVersionId).toBe(v1)
    expect((await access(() => parts.getPart(dir))).currentVersionId).toBe(v1)

    await expect(access(() => parts.setCurrentVersion(dir, randomUUID()))).rejects.toThrow(
      '不在当前零件里',
    )
  })

  it('reports deleted and unreadable versions instead of hiding them', async () => {
    const { dir } = await access(() => parts.createPart({ workspaceRoot: root, name: '底座' }))
    const versions = join(dir, '版本')
    const v1 = await writeShape(versions)
    const v2 = await writeShape(versions, { parentId: v1 })
    await access(() => parts.setCurrentVersion(dir, v2))
    await mkdir(join(versions, 'broken'))
    await writeFile(join(versions, 'broken', 'revision.json'), '{not json')

    await rm(join(versions, v1), { recursive: true })
    await rm(join(versions, v2), { recursive: true })
    await writeShape(versions, { parentId: v2 })

    const part = await access(() => parts.getPart(dir))
    expect(part.currentVersionId).toBeNull()
    expect(part.issues).toEqual(
      expect.arrayContaining([
        { kind: 'missing', id: v2, referencedBy: 'current' },
        { kind: 'missing', id: v2, referencedBy: 'child' },
        expect.objectContaining({ kind: 'unreadable', folder: join(versions, 'broken') }),
      ]),
    )
  })

  it('groups old 产品造型 chains, adopts one in place and suggests the exported version', async () => {
    const legacy = join(root, '产品造型')
    const a1 = await writeShape(legacy, { at: Date.parse('2026-11-26T10:00:00Z') })
    const a2 = await writeShape(legacy, { parentId: a1, at: Date.parse('2026-11-27T10:00:00Z') })
    const a3 = await writeShape(legacy, { parentId: a2, at: Date.parse('2026-11-28T10:00:00Z') })
    const shell = join(legacy, randomUUID())
    await mkdir(shell)
    await writeFile(join(shell, 'check.json'), JSON.stringify({ sourceId: a2 }))
    const b1 = await writeScript(legacy, {
      partName: '盖板',
      generation: 1,
      at: '2026-11-29T10:00:00Z',
    })
    const b2 = await writeScript(legacy, {
      parentId: b1,
      partName: '盖板',
      generation: 2,
      at: '2026-11-30T10:00:00Z',
    })

    const groups = await access(() => parts.listLegacyGroups(root))
    expect(groups.map((g) => [g.rootId, g.inferredName, g.versionCount])).toEqual([
      [b1, '盖板', 2],
      [a1, '未命名零件', 3],
    ])

    const adopted = await access(() =>
      parts.adoptLegacyGroup({ workspaceRoot: root, rootId: a1, name: '底座' }),
    )
    expect(adopted.versions.map((v) => v.label)).toEqual(['底座·第3版', '底座·第2版', '底座·第1版'])
    expect(adopted.versions.map((v) => v.id)).toEqual([a3, a2, a1])
    expect(adopted.suggestedCurrentId).toBe(a2)
    expect(adopted.issues).toEqual([])
    expect((await access(() => parts.listLegacyGroups(root))).map((g) => g.rootId)).toEqual([b1])

    const cover = await access(() =>
      parts.adoptLegacyGroup({ workspaceRoot: root, rootId: b1, name: '盖板' }),
    )
    expect(cover.versions.map((v) => [v.id, v.label, v.evidence])).toEqual([
      [b2, '盖板·第2版', '实测 60 × 40 × 20 mm'],
      [b1, '盖板·第1版', '实测 60 × 40 × 20 mm'],
    ])
    await expect(
      access(() => parts.adoptLegacyGroup({ workspaceRoot: root, rootId: a1, name: '底座2' })),
    ).rejects.toThrow('找不到这组旧版本')

    // Deleting a middle version keeps its descendant in the part with its old number.
    await rm(join(legacy, a2), { recursive: true })
    const afterDelete = await access(() => parts.getPart(adopted.dir))
    expect(afterDelete.versions.map((v) => [v.id, v.label])).toEqual([
      [a3, '底座·第3版'],
      [a1, '底座·第1版'],
    ])
    expect(afterDelete.issues).toEqual([{ kind: 'missing', id: a2, referencedBy: 'child' }])
    expect(await access(() => parts.listLegacyGroups(root))).toEqual([])
  })

  it('refuses unsafe names and existing folders', async () => {
    await expect(
      access(() => parts.createPart({ workspaceRoot: root, name: '../外面' })),
    ).rejects.toThrow()
    await access(() => parts.createPart({ workspaceRoot: root, name: '底座' }))
    await expect(
      access(() => parts.createPart({ workspaceRoot: root, name: '底座' })),
    ).rejects.toThrow('已存在同名文件夹')
  })

  it('treats a damaged manifest as an error without rewriting it', async () => {
    const { dir } = await access(() => parts.createPart({ workspaceRoot: root, name: '底座' }))
    await writeFile(join(dir, '零件.json'), '{"version":2}')
    await expect(access(() => parts.getPart(dir))).rejects.toThrow('格式不对')
    expect(await readFile(join(dir, '零件.json'), 'utf8')).toBe('{"version":2}')
  })
})
