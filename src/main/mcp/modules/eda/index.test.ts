import { blankBoard } from '../../../../shared/eda/kicad-pcb-edit'
import { parseOpenFileRequest, type WorkbenchOpenFileRequest } from '../../../../shared/ipc/eda'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { SMALL_SCHEMATIC } from '../../../../shared/eda/kicad-test-fixtures'
import { KicadDocumentService } from '../../../eda/kicad-document-service'
import { EdaToolModule, translateEdits } from './index'

const PATH = '/workspace/small.kicad_sch'
const context = {
  trustedWorkspace: { kind: 'local' as const, rootPath: '/workspace', workspaceKey: '/workspace' },
}

function setup(path = PATH, content = SMALL_SCHEMATIC) {
  const files = {
    withAccess: <T>(_context: unknown, operation: () => T) => operation(),
    readTextDocument: async () => ({
      path,
      content,
      size: content.length,
      modifiedAt: 0,
      hash: createHash('sha256').update(content).digest('hex'),
    }),
    writeNewFile: vi.fn(async () => {}),
    saveTextDocument: vi.fn(),
    assertReadableFile: vi.fn(async (path: string) => path),
  }
  const documents = new KicadDocumentService(files, {
    checkSchematic: vi.fn(),
    ercSchematic: vi.fn(),
    drcBoard: async () => ({ status: 'missing' as const }),
  })
  const opened: WorkbenchOpenFileRequest[] = []
  const module = new EdaToolModule(documents, files, (request) => opened.push(request), {
    search: async () => [],
  })
  return { module, documents, files, opened }
}

describe('EDA tools for the Agent', () => {
  it('reports a created external schematic without claiming the workbench opened it', async () => {
    const filePath = '/other/demo.kicad_sch'
    const { module, files, opened } = setup(filePath)
    await expect(
      module.execute(
        'schematic_create',
        { filePath },
        { trustedWorkspace: { ...context.trustedWorkspace, fullLocalAccess: true } },
      ),
    ).resolves.toMatchObject({ created: filePath, opened: false })
    expect(files.writeNewFile).toHaveBeenCalledOnce()
    expect(opened).toEqual([])
    await expect(
      module.execute('board_create', { filePath: '/other/demo.kicad_pcb' }, context),
    ).rejects.toThrow('画布')
    expect(files.writeNewFile).toHaveBeenCalledOnce()
  })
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

describe('PCB live view', () => {
  const filePath = '/workspace/live.kicad_pcb'
  const outline = { op: 'add_outline', x: 100, y: 80, width: 32, height: 24 }
  it('reports unsaved edits, review and DRC availability without saving', async () => {
    const { module, ctx, documents, files } = live()
    await documents.open(filePath, { rendererId: 1 })
    const { snapshot } = documents.edit(
      filePath,
      [{ op: 'add_board_outline', x: 10, y: 10, width: 10, height: 10 }],
      'agent',
    )
    await expect(
      module.execute('board_read', { filePath, check: true }, ctx),
    ).resolves.toMatchObject({
      revision: snapshot.revision,
      unsaved: true,
      externalChange: false,
      review: 'agent',
      check: { status: 'missing' },
    })
    expect(files.saveTextDocument).not.toHaveBeenCalled()
  })

  it('rejects checks when an external write lands during inspection', async () => {
    const { module, ctx, documents, files } = live()
    const read = files.readTextDocument
    vi.spyOn(documents, 'drc').mockImplementationOnce(async () => {
      const original = await read()
      files.readTextDocument = async () => ({
        ...original,
        content: original.content + '\n',
        hash: 'next',
      })
      return { status: 'missing' }
    })
    await expect(module.execute('board_read', { filePath, check: true }, ctx)).rejects.toThrow(
      '板面已变化',
    )
    expect(documents.snapshot(filePath).review?.origin).toBe('external')
  })

  function live() {
    const session = new AbortController()
    const app = setup(filePath, blankBoard())
    const ctx = {
      ...context,
      agentGoal: '设计 PCB，等我开始',
      conversationId: 'conv',
      agentRunId: 'run',
      sessionEndSignal: session.signal,
    }
    const draw = () => app.module.execute('board_edit', { filePath, edits: [outline] }, ctx)
    return { ...app, session, ctx, draw }
  }

  it('waits before editing and acknowledges the committed revision only once', async () => {
    const { opened, documents, draw, files } = live()
    const run = draw()
    await vi.waitFor(() => expect(opened.length).toBe(1))
    const wait = opened[0].board!
    expect(parseOpenFileRequest(opened[0])).toEqual(opened[0])
    expect(wait.phase).toBe('waiting')
    expect(documents.snapshot(filePath).dirty).toBe(false)
    expect(documents.boardView.respond(wait.ticket!, 'painted')).toBe(false)
    expect(documents.boardView.respond(wait.ticket!, 'background')).toBe(false)
    expect(documents.boardView.respond(wait.ticket!, 'start')).toBe(true)
    expect(documents.boardView.respond(wait.ticket!, 'start')).toBe(false)
    await vi.waitFor(() => expect(opened.length).toBe(2))
    const step = opened[1].board!
    expect(step).toMatchObject({ runId: 'run', phase: 'applied', revision: wait.revision + 1 })
    expect(documents.snapshot(filePath).review?.origin).toBe('agent')
    expect(documents.boardView.respond(step.ticket!, 'painted')).toBe(true)
    await expect(run).resolves.toMatchObject({ changed: true, saved: false })
    expect(files.saveTextDocument).not.toHaveBeenCalled()
  })

  it('fails closed if cancelled or manually edited during preparation', async () => {
    for (const manual of [false, true]) {
      const { opened, documents, draw, session } = live()
      const run = draw()
      await vi.waitFor(() => expect(opened.length).toBe(1))
      const id = opened[0].board!.ticket!
      if (manual) {
        documents.edit(
          filePath,
          [{ op: 'add_board_outline', x: 50, y: 50, width: 10, height: 10 }],
          'user',
        )
        documents.boardView.respond(id, 'start')
      } else session.abort()
      await expect(run).rejects.toThrow()
      expect(opened.at(-1)?.board?.phase).toBe('failed')
      expect(documents.boardView.respond(id, 'start')).toBe(false)
      if (manual) expect(documents.snapshot(filePath).review).toBeFalsy()
    }
  })

  it('offers a view on first read and paces ordinary design without recording keywords', async () => {
    const { module, ctx, opened, documents } = live()
    const normal = { ...ctx, agentGoal: '设计PCB' }
    await module.execute('board_read', { filePath }, normal)
    expect(opened[0]).toMatchObject({
      path: filePath,
      conversationId: 'conv',
      board: { phase: 'ready' },
    })
    const run = module.execute('board_edit', { filePath, edits: [outline] }, normal)
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    const step = opened[1].board!
    expect(step.phase).toBe('applied')
    expect(documents.boardView.respond(step.ticket!, 'start')).toBe(false)
    expect(documents.boardView.respond(step.ticket!, 'painted')).toBe(true)
    await expect(run).resolves.toMatchObject({ changed: true })
  })

  it('rejects self-approved batches and advances one real edit per display receipt', async () => {
    const { module, ctx, opened, documents } = live()
    const normal = { ...ctx, agentGoal: '画块板', boardDesign: {} }
    const params = { filePath, edits: [outline, { ...outline, x: 150 }] }
    await expect(module.execute('board_edit', params, normal)).rejects.toThrow('board_read')
    await module.execute('board_read', { filePath }, normal)
    await expect(module.execute('board_edit', { ...params, atomic: true }, normal)).rejects.toThrow(
      '整批',
    )
    await expect(
      module.execute('board_create', { filePath: '/workspace/b.kicad_pcb' }, normal),
    ).rejects.toThrow('另一块板')
    const run = module.execute('board_edit', params, normal)
    await vi.waitFor(() => expect(opened).toHaveLength(3))
    expect(documents.snapshot(filePath).revision).toBe(2)
    await expect(module.execute('board_edit', params, normal)).rejects.toThrow('等待')
    const first = opened[2].board!.ticket!
    expect(documents.boardView.respond(first, 'painted')).toBe(true)
    await vi.waitFor(() => expect(opened).toHaveLength(4))
    expect(documents.snapshot(filePath).revision).toBe(3)
    expect(documents.boardView.respond(first, 'painted')).toBe(false)
    expect(documents.boardView.respond(opened[3].board!.ticket!, 'background')).toBe(true)
    await expect(run).resolves.toMatchObject({ applied: 2, changed: true })
  })

  it('keeps the clean board attached when a parallel call is refused during preparation', async () => {
    const { module, ctx, opened, documents } = live()
    const normal = { ...ctx, boardDesign: {} }
    await module.execute('board_read', { filePath }, normal)
    const task = module.execute('board_edit', { filePath, edits: [outline] }, normal)
    await vi.waitFor(() => expect(opened.at(-1)?.board?.phase).toBe('waiting'))
    await expect(module.execute('board_read', { filePath }, normal)).rejects.toThrow('等待')
    expect(documents.isOpen(filePath)).toBe(true)
    documents.boardView.respond(opened.at(-1)!.board!.ticket!, 'start')
    await vi.waitFor(() => expect(opened.at(-1)?.board?.phase).toBe('applied'))
    documents.boardView.respond(opened.at(-1)!.board!.ticket!, 'painted')
    await expect(task).resolves.toMatchObject({ applied: 1 })
  })

  it('stops the plan on manual changes, preserving the completed step', async () => {
    const { module, ctx, opened, documents } = live()
    const normal = { ...ctx, agentGoal: '设计 PCB', boardDesign: {} }
    await module.execute('board_read', { filePath }, normal)
    const run = module.execute(
      'board_edit',
      { filePath, edits: [outline, { ...outline, x: 150 }] },
      normal,
    )
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    documents.edit(
      filePath,
      [{ op: 'add_board_outline', x: 55, y: 55, width: 10, height: 10 }],
      'user',
    )
    documents.boardView.respond(opened[1].board!.ticket!, 'painted')
    await expect(run).rejects.toThrow('已提交 1 步')
    expect(documents.snapshot(filePath).revision).toBe(3)
    expect(opened.at(-1)?.board?.phase).toBe('failed')
  })

  it('holds a slow visible canvas and never treats a timeout as painted', async () => {
    const { module, ctx, opened, documents } = live()
    const normal = { ...ctx, agentGoal: '画板', boardDesign: {} }
    await module.execute('board_read', { filePath }, normal)
    vi.useFakeTimers()
    try {
      const params = { filePath, edits: [outline, { ...outline, x: 150 }] }
      const run = expect(module.execute('board_edit', params, normal)).rejects.toThrow('画布未确认')
      await vi.advanceTimersByTimeAsync(3000)
      expect(opened).toHaveLength(2)
      expect(documents.snapshot(filePath).revision).toBe(2)
      await vi.advanceTimersByTimeAsync(27000)
      await run
      await expect(module.execute('board_edit', params, normal)).rejects.toThrow('本轮已停止')
      expect(documents.snapshot(filePath).revision).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('PCB activity boundary', () => {
  const request = {
    workspaceKey: '/workspace',
    path: '/workspace/live.kicad_pcb',
    conversationId: 'chat',
    board: { runId: 'run', revision: 1, phase: 'applied', label: '板框' },
  }
  it('requires a local board, bounded label and scoped run', () => {
    expect(parseOpenFileRequest(request)).toEqual(request)
    for (const invalid of [
      { path: '/sibling/other.kicad_pcb' },
      { conversationId: null },
      { path: PATH },
      ...[{ label: 'x'.repeat(241) }, { revision: -1 }, { phase: 'waiting' }, { runId: '' }].map(
        (patch) => ({ board: { ...request.board, ...patch } }),
      ),
    ])
      expect(parseOpenFileRequest({ ...request, ...invalid })).toBeNull()
  })
  it('does not unlock a cancelled recording on retry or after timeout', async () => {
    const { documents } = setup()
    const session = new AbortController()
    const signals = documents.boardView
    const show = vi.fn((id: string) => signals.respond(id, 'cancel'))
    for (let i = 0; i < 2; i++)
      await expect(
        signals.start(request.path, session.signal, session.signal, show),
      ).rejects.toThrow('取消')
    expect(show).toHaveBeenCalledTimes(1)
    vi.useFakeTimers()
    try {
      const expired = expect(
        signals.start('/workspace/next.kicad_pcb', session.signal, session.signal, () => {}),
      ).rejects.toThrow('超时')
      await vi.advanceTimersByTimeAsync(55000)
      await expired
      const painted = signals.wait('painted', session.signal, () => {})
      await vi.advanceTimersByTimeAsync(30000)
      expect(await painted).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
