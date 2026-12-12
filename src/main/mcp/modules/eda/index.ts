/**
 * Agent tools for KiCad schematics (ADR 0054). The Agent reads and edits the same open document
 * the workbench shows; edits stay unsaved and highlighted for the user to review and save.
 */
import { isAbsolute } from 'node:path'
import { computeConnectivity, displayReference } from '../../../../shared/eda/kicad-connectivity'
import { parseKicadSchematic, type SchSymbol } from '../../../../shared/eda/kicad-schematic'
import { unescapeKicad } from '../../../../shared/eda/kicad-schematic-render'
import type { SchematicEditOp } from '../../../../shared/eda/kicad-schematic-edit'
import type { FileAccessContext } from '../../../fs/file-service'
import type { SchematicDocumentService } from '../../../eda/schematic-document-service'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

const MAX_SYMBOLS = 1500

const EDA_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'schematic_read',
    description:
      '读取 KiCad 原理图（.kicad_sch）的结构化事实：每个器件的位号、值、封装、全部字段、DNP/BOM 属性、坐标，每个引脚所接网络，每条网络的全部引脚，标签和子图。读取的是 Studio 中正在打开的版本（含用户或你尚未保存的改动）。坐标单位 mm，Y 轴向下。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.kicad_sch 的绝对路径，必须在当前项目内。' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'schematic_edit',
    description:
      '修改 KiCad 原理图：改字段（值、封装、位号或自定义字段）、移动、旋转 90°、镜像、删除、设置 DNP/进 BOM/进电路板。改动进入 Studio 中打开的同一份原理图并在画布上高亮，供用户审阅；不会写盘，由用户按 ⌘S 保存（保存前 KiCad 会在后台校验）。器件用 ref（如 R12；多单元器件移动/旋转时用 U2A 这样带单元字母的位号）或 uuid 指定；导线、标签用 uuid。坐标单位 mm，KiCad 连接格点 1.27 mm。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.kicad_sch 的绝对路径，必须在当前项目内。' },
        edits: {
          type: 'array',
          description: '按顺序执行的修改，最多 100 条。',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['set_field', 'move', 'rotate', 'mirror', 'delete', 'set_attributes'],
              },
              ref: { type: 'string', description: '器件位号，如 R12 或 U2A。' },
              uuid: { type: 'string', description: '对象 uuid（来自 schematic_read）。' },
              field: {
                type: 'string',
                description: 'set_field：字段名，如 Value、Footprint、Reference。',
              },
              value: { type: 'string', description: 'set_field：新值。' },
              dx: { type: 'number', description: 'move：X 方向移动 mm。' },
              dy: { type: 'number', description: 'move：Y 方向移动 mm（向下为正）。' },
              axis: { type: 'string', enum: ['x', 'y'], description: 'mirror：镜像轴。' },
              dnp: { type: 'boolean' },
              inBom: { type: 'boolean' },
              onBoard: { type: 'boolean' },
            },
            required: ['op'],
          },
        },
      },
      required: ['filePath', 'edits'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'workbench_open_file',
    description:
      '在 Studio 工作台打开一个文件给用户看（原理图、电路板、文档、图片等都在 Studio 自己的标签页中显示）。不要让用户去外部程序（如 KiCad）打开文件，改用此工具。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '文件绝对路径，必须在当前项目内。' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
]

export interface EdaToolFiles {
  withAccess<T>(context: FileAccessContext, operation: () => T): T
  assertReadableFile(filePath: string): Promise<string>
}

export class EdaToolModule implements ToolModule {
  readonly name = 'eda'
  readonly tools = EDA_TOOL_DEFINITIONS

  constructor(
    private readonly documents: SchematicDocumentService,
    private readonly files: EdaToolFiles,
    private readonly requestOpen: (path: string) => void,
  ) {}

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const filePath = typeof params.filePath === 'string' ? params.filePath : ''
    if (!filePath || !isAbsolute(filePath)) throw new Error('filePath 必须是绝对路径')
    const access = accessFor(context)
    switch (toolName) {
      case 'workbench_open_file': {
        const safe = await this.files.withAccess(access, () =>
          this.files.assertReadableFile(filePath),
        )
        this.requestOpen(safe)
        return { opened: safe }
      }
      case 'schematic_read': {
        const snapshot = await this.documents.attach(filePath, access)
        return describeSchematic(snapshot.text, snapshot.dirty)
      }
      case 'schematic_edit': {
        const snapshot = await this.documents.attach(filePath, access)
        const ops = translateEdits(snapshot.text, params.edits)
        const outcome = this.documents.edit(snapshot.path, ops, 'agent')
        this.requestOpen(snapshot.path)
        return {
          applied: ops.length,
          changed: outcome.changed,
          saved: false,
          note: '改动已在 Studio 原理图中高亮，等待用户审阅；用户按 ⌘S 保存，保存前 KiCad 会校验文件。',
        }
      }
      default:
        throw new Error(`未知原理图工具: ${toolName}`)
    }
  }
}

function accessFor(context: ToolExecutionContext | undefined): FileAccessContext {
  const workspace = context?.trustedWorkspace
  if (workspace?.kind !== 'local') throw new Error('原理图工具只支持本地项目')
  return { trustedWorkspace: workspace, ownerDeskFiles: context?.ownerDeskFiles }
}

function describeSchematic(text: string, unsaved: boolean): unknown {
  const schematic = parseKicadSchematic(text)
  const connectivity = computeConnectivity(schematic)
  const netName = (symbol: SchSymbol, number: string): string | null => {
    const index = connectivity.pinNet.get(`${symbol.uuid}:${number}`)
    return index === undefined ? null : unescapeKicad(connectivity.nets[index].name)
  }
  const symbols = schematic.symbols.slice(0, MAX_SYMBOLS).map((symbol) => ({
    uuid: symbol.uuid,
    ref: displayReference(schematic, symbol),
    libId: symbol.libId,
    value: symbol.value,
    footprint: symbol.footprint,
    at: symbol.at,
    angle: symbol.angle,
    mirror: symbol.mirror,
    unit: symbol.unit,
    dnp: symbol.dnp,
    inBom: symbol.inBom,
    onBoard: symbol.onBoard,
    fields: Object.fromEntries(
      symbol.fields
        .filter((field) => field.value !== '' && field.value !== '~')
        .map((field) => [field.name, field.value]),
    ),
    pins: connectivity.pins
      .filter((pin) => pin.symbolUuid === symbol.uuid)
      .map((pin) => ({
        number: pin.number,
        name: unescapeKicad(pin.name),
        type: pin.electricalType,
        at: pin.at,
        net: netName(symbol, pin.number),
      })),
  }))
  return {
    unsaved,
    title: schematic.title,
    paper: schematic.paper.name,
    units: 'mm（Y 轴向下）',
    symbolCount: schematic.symbols.length,
    truncated: schematic.symbols.length > MAX_SYMBOLS,
    symbols,
    nets: connectivity.nets
      .filter((net) => net.pins.some((pin) => !pin.reference.startsWith('#')))
      .map((net) => ({
        name: unescapeKicad(net.name),
        pins: net.pins
          .filter((pin) => !pin.reference.startsWith('#'))
          .map((pin) => `${pin.reference}.${pin.number}`),
      })),
    labels: schematic.labels.map((label) => ({
      uuid: label.uuid,
      kind: label.kind,
      text: unescapeKicad(label.text),
      at: label.at,
    })),
    wires: schematic.wires.length,
    sheets: schematic.sheets.map((sheet) => ({
      uuid: sheet.uuid,
      name: sheet.name,
      file: sheet.file,
    })),
  }
}

/** Agent edits name parts by reference; resolve them to the uuids the document operations use. */
export function translateEdits(text: string, raw: unknown): SchematicEditOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('edits 不能为空')
  if (raw.length > 100) throw new Error('一次最多 100 条修改')
  const schematic = parseKicadSchematic(text)
  const resolveTargets = (edit: Record<string, unknown>, allUnits: boolean): string[] => {
    if (typeof edit.uuid === 'string' && edit.uuid) return [edit.uuid]
    const ref = typeof edit.ref === 'string' ? edit.ref.trim() : ''
    if (!ref) throw new Error(`${String(edit.op)} 需要 ref 或 uuid`)
    const exact = schematic.symbols.filter((symbol) => displayReference(schematic, symbol) === ref)
    if (exact.length) return exact.map((symbol) => symbol.uuid)
    const units = schematic.symbols.filter((symbol) => symbol.reference === ref)
    if (units.length === 0) throw new Error(`原理图里没有位号 ${ref}`)
    if (units.length > 1 && !allUnits) {
      throw new Error(
        `${ref} 有多个单元（${units.map((symbol) => displayReference(schematic, symbol)).join('、')}），请指明单元`,
      )
    }
    return units.map((symbol) => symbol.uuid)
  }
  const ops: SchematicEditOp[] = []
  for (const value of raw) {
    if (typeof value !== 'object' || value === null) throw new Error('每条修改必须是对象')
    const edit = value as Record<string, unknown>
    switch (edit.op) {
      case 'set_field': {
        if (typeof edit.field !== 'string' || typeof edit.value !== 'string') {
          throw new Error('set_field 需要 field 和 value')
        }
        for (const uuid of resolveTargets(edit, true)) {
          ops.push({ op: 'set_field', uuid, field: edit.field, value: edit.value })
        }
        break
      }
      case 'move': {
        const dx = Number(edit.dx ?? 0)
        const dy = Number(edit.dy ?? 0)
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('move 需要数字 dx/dy')
        ops.push({ op: 'move', uuids: resolveTargets(edit, false), dx, dy })
        break
      }
      case 'rotate':
        for (const uuid of resolveTargets(edit, false)) ops.push({ op: 'rotate', uuid })
        break
      case 'mirror': {
        const axis = edit.axis === 'x' ? 'x' : edit.axis === 'y' ? 'y' : null
        if (!axis) throw new Error('mirror 需要 axis: x 或 y')
        for (const uuid of resolveTargets(edit, false)) ops.push({ op: 'mirror', uuid, axis })
        break
      }
      case 'delete':
        ops.push({ op: 'delete', uuids: resolveTargets(edit, true) })
        break
      case 'set_attributes':
        for (const uuid of resolveTargets(edit, true)) {
          ops.push({
            op: 'set_attributes',
            uuid,
            ...(typeof edit.dnp === 'boolean' ? { dnp: edit.dnp } : {}),
            ...(typeof edit.inBom === 'boolean' ? { inBom: edit.inBom } : {}),
            ...(typeof edit.onBoard === 'boolean' ? { onBoard: edit.onBoard } : {}),
          })
        }
        break
      default:
        throw new Error(`不支持的修改：${String(edit.op)}`)
    }
  }
  return ops
}
