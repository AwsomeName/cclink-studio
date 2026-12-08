import type { AltiumSchDoc } from 'altiumts'
import { describe, expect, it, vi } from 'vitest'
import { ALTIUM_INDEX_CACHE_LIMIT, ALTIUM_INDEX_MAX_FILES } from '../../shared/ipc/altium'
import { altiumIndexPartsRequestSchema } from '../../shared/ipc/altium-schema'
import type { FsDirEntry, FsFileStat } from '../../shared/ipc/fs'
import {
  extractSheetPinNames,
  stripAltiumPinNegation,
  type ParsedAltiumPartIndex,
} from './altium-part-index-parser'
import { AltiumPartIndexer, type AltiumPartIndexFileAccess } from './altium-part-indexer'

interface VirtualFsEntry {
  type: 'file' | 'directory'
  mtimeMs: number
  size: number
  symbolicLink?: FsDirEntry['symbolicLink']
  outsideWorkspace?: boolean
  parsed?: ParsedAltiumPartIndex
}

function createVirtualFs(
  root: string,
  tree: Record<string, VirtualFsEntry>,
): AltiumPartIndexFileAccess {
  return {
    getCurrentAccessRoot: () => root,
    stat: async (filePath: string): Promise<FsFileStat> => {
      const entry = tree[filePath]
      if (entry?.outsideWorkspace || (!filePath.startsWith(root))) {
        throw new Error(`OUTSIDE_WORKSPACE: ${filePath}`)
      }
      if (!entry) throw new Error(`ENOENT: ${filePath}`)
      const name = filePath.split('/').pop() ?? filePath
      const dot = name.lastIndexOf('.')
      return {
        name,
        path: filePath,
        type: entry.type,
        extension: dot >= 0 ? name.slice(dot).toLowerCase() : undefined,
        size: entry.size,
        modifiedAt: entry.mtimeMs,
        createdAt: entry.mtimeMs,
      }
    },
    readDir: async (dirPath: string) => {
      if (!dirPath.startsWith(root)) throw new Error(`OUTSIDE_WORKSPACE: ${dirPath}`)
      const prefix = `${dirPath.replace(/\/+$/, '')}/`
      const children: Array<
        Pick<FsDirEntry, 'name' | 'path' | 'type' | 'extension' | 'symbolicLink'>
      > = []
      for (const [candidatePath, entry] of Object.entries(tree)) {
        if (!candidatePath.startsWith(prefix)) continue
        const rest = candidatePath.slice(prefix.length)
        if (!rest || rest.includes('/')) continue
        if (rest.startsWith('.')) continue
        const dot = rest.lastIndexOf('.')
        children.push({
          name: rest,
          path: candidatePath,
          type: entry.type,
          extension: entry.type === 'file' && dot >= 0 ? rest.slice(dot).toLowerCase() : undefined,
          symbolicLink: entry.symbolicLink,
        })
      }
      return children
    },
    readAuthorizedAltiumBytes: async (filePath: string) => {
      const entry = tree[filePath]
      if (!entry || entry.outsideWorkspace || !filePath.startsWith(root)) {
        throw new Error(`OUTSIDE_WORKSPACE: ${filePath}`)
      }
      return {
        path: filePath,
        fileName: filePath.split('/').pop() ?? filePath,
        buffer: Buffer.from('altium-bytes'),
        mtimeMs: entry.mtimeMs,
        size: entry.size,
      }
    },
  }
}

describe('AltiumPartIndexer bounds, security & caching', () => {
  it('validates altium:indexParts request schema strictly', () => {
    expect(altiumIndexPartsRequestSchema.parse({ roots: ['/ws/生产'] })).toEqual({
      roots: ['/ws/生产'],
    })
    expect(() => altiumIndexPartsRequestSchema.parse({ roots: [] })).toThrow()
    expect(() =>
      altiumIndexPartsRequestSchema.parse({
        roots: Array.from({ length: 33 }, (_, i) => `/ws/f${i}`),
      }),
    ).toThrow()
    expect(() =>
      altiumIndexPartsRequestSchema.parse({ roots: ['/ws/bad\0path'] }),
    ).toThrow()
    expect(() =>
      altiumIndexPartsRequestSchema.parse({ roots: ['/ws/生产'], extra: true }),
    ).toThrow()
  })

  it('rejects outside-workspace paths and skips nested symlinks, hidden files, and depth > 2', async () => {
    const tree: Record<string, VirtualFsEntry> = {
      '/ws/生产': { type: 'directory', mtimeMs: 1, size: 0 },
      '/ws/生产/20260210_pcb': { type: 'directory', mtimeMs: 1, size: 0 },
      '/ws/生产/20260210_pcb/power_audio.SchDoc': {
        type: 'file',
        mtimeMs: 100,
        size: 2048,
        parsed: {
          kind: 'drawing-parts',
          documentKind: 'schematic',
          parts: [{ designator: 'U6', comment: 'EA3059C', side: 'unknown' }],
          pinNames: ['LX1', 'FB1'],
        },
      },
      '/ws/生产/20260210_pcb/._MCU.schdoc': {
        type: 'file',
        mtimeMs: 100,
        size: 4096,
      },
      '/ws/生产/escape-link': {
        type: 'directory',
        mtimeMs: 1,
        size: 0,
        symbolicLink: { target: '/etc' },
      },
      '/ws/生产/d1': { type: 'directory', mtimeMs: 1, size: 0 },
      '/ws/生产/d1/d2': { type: 'directory', mtimeMs: 1, size: 0 },
      '/ws/生产/d1/d2/ok_depth2.SchDoc': {
        type: 'file',
        mtimeMs: 100,
        size: 1024,
        parsed: {
          kind: 'drawing-parts',
          documentKind: 'schematic',
          parts: [{ designator: 'R1', side: 'unknown' }],
          pinNames: [],
        },
      },
      '/ws/生产/d1/d2/d3': { type: 'directory', mtimeMs: 1, size: 0 },
      '/ws/生产/d1/d2/d3/too_deep_depth3.SchDoc': {
        type: 'file',
        mtimeMs: 100,
        size: 1024,
        parsed: {
          kind: 'drawing-parts',
          documentKind: 'schematic',
          parts: [{ designator: 'U999', side: 'unknown' }],
          pinNames: [],
        },
      },
    }

    const parseSpy = vi.fn(async ({ path }: { path: string }) => {
      const parsed = tree[path]?.parsed
      if (!parsed) throw new Error(`unexpected parse: ${path}`)
      return parsed
    })
    const indexer = new AltiumPartIndexer(parseSpy)
    const fs = createVirtualFs('/ws', tree)

    const result = await indexer.indexParts(fs, {
      roots: ['/etc/passwd.SchDoc', '/ws/生产'],
    })

    expect(result.skipped).toContainEqual({
      path: '/etc/passwd.SchDoc',
      reason: 'outside-workspace',
    })
    expect(result.documents.map((d) => d.fileName)).toEqual([
      'power_audio.SchDoc',
      'ok_depth2.SchDoc',
    ])
    // Depth 3 file and hidden AppleDouble file were never parsed
    expect(parseSpy).toHaveBeenCalledTimes(2)
  })

  it('prioritizes .PrjPcb declared sheets, enforces <= 20 files limit, and caches by (path, mtimeMs, size)', async () => {
    const tree: Record<string, VirtualFsEntry> = {
      '/ws/proj': { type: 'directory', mtimeMs: 1, size: 0 },
      '/ws/proj/board.PrjPcb': {
        type: 'file',
        mtimeMs: 10,
        size: 512,
        parsed: {
          kind: 'project-references',
          references: ['z_main.SchDoc', '..\\..\\outside.SchDoc'],
        },
      },
      '/ws/proj/z_main.SchDoc': {
        type: 'file',
        mtimeMs: 50,
        size: 1000,
        parsed: {
          kind: 'drawing-parts',
          documentKind: 'schematic',
          parts: [{ designator: 'U6', side: 'unknown' }],
          pinNames: [],
        },
      },
    }
    for (let i = 1; i <= 24; i++) {
      const name = `sheet_${String(i).padStart(2, '0')}.SchDoc`
      tree[`/ws/proj/${name}`] = {
        type: 'file',
        mtimeMs: 20,
        size: 800,
        parsed: {
          kind: 'drawing-parts',
          documentKind: 'schematic',
          parts: [{ designator: `R${i}`, side: 'unknown' }],
          pinNames: [],
        },
      }
    }

    const parseSpy = vi.fn(async ({ path }: { path: string }) => tree[path]!.parsed!)
    const indexer = new AltiumPartIndexer(parseSpy)
    const fs = createVirtualFs('/ws', tree)

    const first = await indexer.indexParts(fs, { roots: ['/ws/proj'] })
    expect(first.documents).toHaveLength(ALTIUM_INDEX_MAX_FILES)
    // .PrjPcb declared z_main.SchDoc wins slot 0 despite sorting last alphabetically!
    expect(first.documents[0].fileName).toBe('z_main.SchDoc')
    expect(first.documents[0].projectOrder).toBe(0)
    // ..\\..\\outside.SchDoc rejected as outside-workspace, excess 5 sheets marked limit-reached
    expect(first.skipped.some((s) => s.reason === 'outside-workspace')).toBe(true)
    expect(first.skipped.filter((s) => s.reason === 'limit-reached')).toHaveLength(5)
    expect(parseSpy).toHaveBeenCalledTimes(1 + ALTIUM_INDEX_MAX_FILES)

    // Second call with identical (mtimeMs, size) hits LRU cache -> 0 worker calls!
    parseSpy.mockClear()
    const second = await indexer.indexParts(fs, { roots: ['/ws/proj'] })
    expect(second.documents).toHaveLength(ALTIUM_INDEX_MAX_FILES)
    expect(parseSpy).toHaveBeenCalledTimes(0)

    // Modifying mtimeMs on z_main.SchDoc invalidates only that 1 cached drawing!
    tree['/ws/proj/z_main.SchDoc'].mtimeMs = 99
    const third = await indexer.indexParts(fs, { roots: ['/ws/proj'] })
    expect(third.documents[0].mtimeMs).toBe(99)
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it('caps the drawing LRU cache at ALTIUM_INDEX_CACHE_LIMIT (64)', async () => {
    const tree: Record<string, VirtualFsEntry> = {}
    for (let i = 0; i < 72; i++) {
      tree[`/ws/s_${i}.SchDoc`] = {
        type: 'file',
        mtimeMs: 1,
        size: 100,
        parsed: {
          kind: 'drawing-parts',
          documentKind: 'schematic',
          parts: [{ designator: `C${i}`, side: 'unknown' }],
          pinNames: [],
        },
      }
    }
    const indexer = new AltiumPartIndexer(async ({ path }) => tree[path]!.parsed!)
    const fs = createVirtualFs('/ws', tree)
    for (let batch = 0; batch < 4; batch++) {
      const roots = Array.from({ length: 18 }, (_, j) => `/ws/s_${batch * 18 + j}.SchDoc`)
      await indexer.indexParts(fs, { roots })
    }
    expect(indexer.cacheSize).toBe(ALTIUM_INDEX_CACHE_LIMIT)
  })

  it('strips Altium active-low backslashes when extracting schematic pin names', () => {
    expect(stripAltiumPinNegation('R\\S\\T\\')).toBe('RST')
    expect(stripAltiumPinNegation('\\CS')).toBe('CS')
    const makeRecord = (fields: Record<string, string>) => ({
      getCaseInsensitive: (key: string) => fields[key.toUpperCase()],
      getDecoded: (key: string) => fields[key.toUpperCase()],
    })
    const doc = {
      records: [
        makeRecord({ RECORD: '2', NAME: 'FB1' }),
        makeRecord({ RECORD: '2', NAME: 'E\\N\\1\\' }),
        makeRecord({ RECORD: '2', NAME: '*' }),
      ],
    } as unknown as AltiumSchDoc
    expect(extractSheetPinNames(doc)).toEqual(['FB1', 'EN1'])
  })
})
