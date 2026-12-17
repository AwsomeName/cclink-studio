import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { SMALL_SCHEMATIC } from '../../../../shared/eda/kicad-test-fixtures'
import { KicadDocumentService } from '../../../eda/kicad-document-service'
import { EdaToolModule, translateEdits } from './index'

const PATH = '/workspace/small.kicad_sch'
const context = {
  trustedWorkspace: { kind: 'local' as const, rootPath: '/workspace', workspaceKey: '/workspace' },
}

function setup() {
  const content = SMALL_SCHEMATIC
  const files = {
    withAccess: <T>(_context: unknown, operation: () => T) => operation(),
    readTextDocument: async () => ({
      path: PATH,
      content,
      size: content.length,
      modifiedAt: 0,
      hash: createHash('sha256').update(content).digest('hex'),
    }),
    saveTextDocument: vi.fn(),
    assertReadableFile: vi.fn(async (path: string) => path),
  }
  const documents = new KicadDocumentService(files, {
    checkSchematic: vi.fn(),
    ercSchematic: vi.fn(),
  })
  const opened: { workspaceKey: string; path: string }[] = []
  const module = new EdaToolModule(documents, files, (request) => opened.push(request), {
    search: async () => [],
  })
  return { module, documents, files, opened }
}

describe('EDA tools for the Agent', () => {
  it('reads parts with their pin nets, unsaved edits included', async () => {
    const { module } = setup()
    const result = (await module.execute('schematic_read', { filePath: PATH }, context)) as {
      unsaved: boolean
      symbols: Array<{ ref: string; value: string; pins: Array<{ number: string; net: string }> }>
      nets: Array<{ name: string; pins: string[] }>
    }
    expect(result.unsaved).toBe(false)
    expect(result.symbols[0]).toMatchObject({ ref: 'R1', value: '10k' })
    expect(result.symbols[0].pins.map((pin) => pin.net)).toEqual(['VOUT', 'VMID'])
    expect(result.nets.find((net) => net.name === 'VOUT')?.pins).toEqual(['R1.1'])
  })

  it('applies edits by reference to the shared document for review, without saving', async () => {
    const { module, documents, files, opened } = setup()
    const result = await module.execute(
      'schematic_edit',
      {
        filePath: PATH,
        edits: [
          { op: 'set_field', ref: 'R1', field: 'Value', value: '4.7k' },
          { op: 'set_attributes', ref: 'R1', dnp: true },
        ],
      },
      context,
    )
    expect(result).toMatchObject({ applied: 2, changed: true, saved: false })
    const snapshot = documents.snapshot(PATH)
    expect(snapshot).toMatchObject({ dirty: true, review: { origin: 'agent' } })
    expect(snapshot.text).toContain('"4.7k"')
    expect(files.saveTextDocument).not.toHaveBeenCalled()
    expect(opened).toEqual([{ workspaceKey: '/workspace', path: PATH }])
  })

  it('opens files in the workbench instead of an outside program', async () => {
    const { module, opened } = setup()
    await module.execute(
      'workbench_open_file',
      { filePath: '/workspace/board.kicad_pcb', workspaceKey: '/other', conversationId: 'forged' },
      { ...context, conversationId: 'source' },
    )
    expect(opened).toEqual([
      { workspaceKey: '/workspace', path: '/workspace/board.kicad_pcb', conversationId: 'source' },
    ])
  })

  it('never routes a readable out-of-project file or accepts an Agent-supplied workspace', async () => {
    const { module, opened } = setup()
    await expect(
      module.execute(
        'workbench_open_file',
        { filePath: '/workspace-b/a.step', workspaceKey: '/workspace-b' },
        context,
      ),
    ).rejects.toThrow('来源项目')
    expect(opened).toEqual([])
  })

  it('refuses remote workspaces and relative paths', async () => {
    const { module } = setup()
    await expect(
      module.execute('schematic_read', { filePath: 'small.kicad_sch' }, context),
    ).rejects.toThrow('绝对路径')
    await expect(
      module.execute(
        'schematic_read',
        { filePath: PATH },
        { trustedWorkspace: { kind: 'remote', workspaceKey: 'x' } },
      ),
    ).rejects.toThrow('本地项目')
  })

  it('names unknown references and asks for a unit letter when a part has several', () => {
    expect(() => translateEdits(SMALL_SCHEMATIC, [{ op: 'rotate', ref: 'R9' }])).toThrow(
      '没有位号 R9',
    )
    expect(() => translateEdits(SMALL_SCHEMATIC, [{ op: 'explode', ref: 'R1' }])).toThrow('不支持')
    // Moving keeps wires connected (KiCad's drag) unless the Agent asks to detach them.
    expect(translateEdits(SMALL_SCHEMATIC, [{ op: 'move', ref: 'R1', dx: 2.54 }])).toEqual([
      { op: 'drag', uuids: ['sym-r1'], dx: 2.54, dy: 0 },
    ])
    expect(
      translateEdits(SMALL_SCHEMATIC, [{ op: 'move', ref: 'R1', dx: 2.54, detach: true }]),
    ).toEqual([{ op: 'move', uuids: ['sym-r1'], dx: 2.54, dy: 0 }])
  })
})
