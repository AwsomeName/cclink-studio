/**
 * Agent tools for KiCad schematics (ADR 0054). The Agent reads and edits the same open document
 * the workbench shows; edits stay unsaved and highlighted for the user to review and save.
 */
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import {
  parseOpenFileRequest,
  type BoardActivity,
  type WorkbenchOpenFileRequest,
  type SchematicPageInfo,
} from '../../../../shared/ipc/eda'
import { boardEditSteps } from '../../../eda/board-edit-steps'
import { waitBeforeBoardEdit } from '../../../eda/board-design'
import { sheetAccess } from '../../../eda/kicad-sheet-project'
import { computeConnectivity, displayReference } from '../../../../shared/eda/kicad-connectivity'
import { parseKicadSchematic, type SchSymbol } from '../../../../shared/eda/kicad-schematic'
import {
  boardBounds,
  parseKicadBoard,
  type KicadBoard,
  type PcbFootprint,
} from '../../../../shared/eda/kicad-pcb'
import { computeBoardConnectivity } from '../../../../shared/eda/kicad-pcb-connectivity'
import type { BoardEditOp } from '../../../../shared/eda/kicad-pcb-edit'
import {
  planPair,
  resolvePairStart,
  meander,
  type PairLeg,
} from '../../../../shared/eda/kicad-pns-tuning'
import { parseBoardRules, type BoardRules } from '../../../../shared/eda/kicad-rules'
import { measureLengths } from '../../../../shared/eda/kicad-length'
import { footprintToBoard } from '../../../../shared/eda/kicad-pcb-geometry'
import { unescapeKicad } from '../../../../shared/eda/kicad-schematic-render'
import type { SchematicEditOp } from '../../../../shared/eda/kicad-schematic-edit'
import type { FileAccessContext } from '../../../fs/file-service'
import type { KicadSymbolLibraries } from '../../../eda/kicad-symbol-library'
import type { KicadDocumentService } from '../../../eda/kicad-document-service'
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
        root: { type: 'string', description: '层级工程的根图路径。' },
        instance: { type: 'string', description: '子图复用时选择 schematic_read 返回的实例路径。' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'schematic_edit',
    description:
      '修改 KiCad 原理图：放置库里的器件（place_symbol，libId 先用 schematic_search_symbols 查）、连线（add_wire，按点序列，端点要落在引脚端点或已有导线端点上才算连接；T 形接点会自动加连接点）、加网络标签（add_label）、加不连接标记（add_no_connect）；改字段（值、封装、位号或自定义字段）、移动、旋转 90°、镜像、删除、设置 DNP/进 BOM/进电路板。放置后用 schematic_read 取引脚坐标再连线。改动进入 Studio 中打开的同一份原理图并在画布上高亮，供用户审阅；不会写盘，由用户按 ⌘S 保存（保存前 KiCad 会在后台校验）。器件用 ref（如 R12；多单元器件移动/旋转时用 U2A）或 uuid 指定；导线、标签用 uuid。坐标单位 mm，Y 轴向下，所有坐标放在 1.27 mm 格点上。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.kicad_sch 的绝对路径，必须在当前项目内。' },
        root: { type: 'string', description: '层级工程的根图路径。' },
        instance: { type: 'string', description: '子图复用时选择 schematic_read 返回的实例路径。' },
        edits: {
          type: 'array',
          description: '按顺序执行的修改，最多 100 条。',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: [
                  'place_symbol',
                  'add_wire',
                  'add_bus',
                  'add_bus_entry',
                  'add_hierarchical_label',
                  'add_label',
                  'add_no_connect',
                  'set_field',
                  'move',
                  'rotate',
                  'mirror',
                  'delete',
                  'set_attributes',
                ],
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
              detach: {
                type: 'boolean',
                description:
                  'move：默认连在引脚上的导线跟随（KiCad 的拖动 G，必要时加拐点保持横平竖直）；设为 true 则只移动对象、导线断开（KiCad 的移动 M）。',
              },
              axis: { type: 'string', enum: ['x', 'y'], description: 'mirror：镜像轴。' },
              dnp: { type: 'boolean' },
              inBom: { type: 'boolean' },
              onBoard: { type: 'boolean' },
              libId: {
                type: 'string',
                description: 'place_symbol：库符号，如 Device:R、power:GND。',
              },
              x: {
                type: 'number',
                description: 'place_symbol / add_label / add_no_connect：X（mm）。',
              },
              y: {
                type: 'number',
                description: 'place_symbol / add_label / add_no_connect：Y（mm）。',
              },
              angle: { type: 'number', description: 'place_symbol / add_label：0、90、180、270。' },
              unit: { type: 'number', description: 'place_symbol：多单元器件的单元号，默认 1。' },
              footprint: { type: 'string', description: 'place_symbol：封装。' },
              points: {
                type: 'array',
                description: 'add_wire：点序列 [[x, y], …]，相邻两点之间一段导线。',
                items: { type: 'array', items: { type: 'number' } },
              },
              text: { type: 'string', description: 'add_label：网络名。' },
              global: { type: 'boolean', description: 'add_label：true 为全局标签。' },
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
    name: 'schematic_search_symbols',
    description:
      '在本工程的符号库和本机 KiCad 自带符号库中搜索器件，返回 libId（库:符号）、描述、位号前缀、是否电源符号。用于 schematic_edit 的 place_symbol。电源和地用 power 库（如 power:GND、power:+3V3）。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '要放置器件的 .kicad_sch 绝对路径。' },
        query: { type: 'string', description: '关键词，如 “resistor”、“LIS2DH12”、“LDO 3.3V”。' },
      },
      required: ['filePath', 'query'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'schematic_create',
    description:
      '在项目里新建一份空白 KiCad 原理图（A4）并在 Studio 中打开；文件已存在时拒绝。之后用 schematic_edit 放器件和连线。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: '新 .kicad_sch 的绝对路径，必须在当前项目内且不存在。',
        },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'board_read',
    description:
      '读取 KiCad 电路板（.kicad_pcb）的结构化事实：板框范围、每个封装的位号、值、封装名、所在面、位置与角度、尺寸、每个焊盘的网络和坐标，以及还没连上的飞线（哪两个焊盘之间缺连接）。读取 Studio 文档服务的当前版本和磁盘冲突、审阅状态。发现冲突请在现有标签比较，保留草稿，不要要求关闭重开。可用 check 只读检查当前版本。坐标单位 mm，Y 轴向下。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        check: {
          type: 'boolean',
          description: '使用 KiCad 检查当前板面，不保存。返回规则、未连接和原理图一致性摘要。',
        },
        lengths: {
          type: 'boolean',
          description: '包含各网络走线、过孔、封装内长度、目标和规则来源，以及可调走线的 uuid。',
        },
        filePath: { type: 'string', description: '.kicad_pcb 的绝对路径，必须在当前项目内。' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'board_edit',
    description:
      '修改 KiCad 电路板。可按顺序提交多个 edits，Studio 按器件、连接逐步执行。中途停止保留已完成的修改。过孔坐标须在路径点中。移动封装（move，dx/dy 毫米，或 x/y 给出目标位置）、旋转 90°（rotate）、换面（flip）、改位号或值（set_field）、删除（delete：封装用 ref，走线/过孔/覆铜用 uuid）、加矩形板框（add_outline，x/y 左上角，width/height 毫米）、布线（route：net、width（默认 0.25）、segments 按层给点、vias 给过孔点；端点放在焊盘中心，焊盘坐标来自 board_read）、差分对（route_diff_pair：net、layer、start、legs），调长度（tune_length：uuid、x、y、可选 target），铺铜（add_zone：net、layer，outline 省略则整块板框）。铺铜后用 board_fill_zones 让 KiCad 计算填充。改动进入 Studio 中打开的同一块电路板并高亮，供用户审阅；不会写盘，由用户按 ⌘S 保存（保存后 KiCad 跑 DRC 检查间距与连通）。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.kicad_pcb 的绝对路径。' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 64,
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: [
                  'move',
                  'rotate',
                  'flip',
                  'set_field',
                  'delete',
                  'add_outline',
                  'route_diff_pair',
                  'tune_length',
                  'route',
                  'add_zone',
                ],
              },
              net: { type: 'string', description: 'route / add_zone：网络名（来自 board_read）。' },
              layer: { type: 'string', description: 'add_zone：铜层，如 B.Cu。' },
              start: {
                type: 'array',
                items: { type: 'number' },
                description: 'route_diff_pair：首个焊盘中心 [x,y]',
              },
              legs: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    end: { type: 'array', items: { type: 'number' } },
                    via: { type: 'boolean' },
                    pad: { type: 'boolean' },
                  },
                  required: ['end'],
                },
                description:
                  'route_diff_pair：end 为中心线拐点，via 成对换层，pad 为 true 时 end 为终点焊盘中心',
              },
              target: {
                type: 'number',
                description:
                  'tune_length：临时目标 mm，省略使用工程长度约束。x/y 给出蛇形线拖动位置，uuid 指定走线。',
              },
              segments: {
                type: 'array',
                description:
                  'route：按层分段的走线，[{layer: "F.Cu", points: [[x, y], …]}, …]；相邻点之间一段直线，建议 0°/45°/90°。',
                items: { type: 'object' },
              },
              vias: {
                type: 'array',
                description: 'route：过孔位置 [[x, y], …]，连通 F.Cu 与 B.Cu。',
                items: { type: 'array', items: { type: 'number' } },
              },
              outline: {
                type: 'array',
                description: 'add_zone：覆铜边界 [[x, y], …]；省略时按板框内缩 0.5 mm。',
                items: { type: 'array', items: { type: 'number' } },
              },
              ref: { type: 'string' },
              uuid: { type: 'string' },
              dx: { type: 'number' },
              dy: { type: 'number' },
              detach: {
                type: 'boolean',
                description:
                  'move：默认连在该封装焊盘上的走线跟着拉伸、焊盘内过孔一起移动；设为 true 则只移动封装。',
              },
              x: { type: 'number' },
              y: { type: 'number' },
              degrees: { type: 'number', description: 'rotate：角度，默认 90。' },
              field: { type: 'string', description: 'set_field：Reference 或 Value。' },
              value: { type: 'string' },
              width: { type: 'number' },
              height: { type: 'number' },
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
    name: 'board_fill_zones',
    description:
      '让 KiCad 在后台计算电路板全部覆铜的填充（移动器件、改走线或新铺铜后都需要重新填充），结果写回 Studio 中打开的电路板并高亮供审阅，不写盘。需要本机 KiCad。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.kicad_pcb 的绝对路径。' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'board_update_from_schematic',
    description:
      '按同名原理图（已保存的版本）更新电路板：从封装库加上缺少的封装（放在板框下方，待摆放）、更新位号和值、给每个焊盘设置网络。改动高亮供用户审阅，不写盘。原理图需先保存；需要本机 KiCad 在后台生成网表。返回新增、更新和需要用户处理的问题。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '.kicad_pcb 的绝对路径。' },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'board_create',
    description:
      '在项目里新建一块空白 KiCad 电路板（双层）并在 Studio 中打开；文件已存在时拒绝。通常与根原理图同名（如 ring.kicad_pcb），之后用 board_edit 加板框、board_update_from_schematic 导入封装。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: '新 .kicad_pcb 的绝对路径，必须在当前项目内且不存在。',
        },
      },
      required: ['filePath'],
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
  readDir?: (dir: string) => Promise<{ name: string }[]>
  withAccess<T>(context: FileAccessContext, operation: () => T): T
  assertReadableFile(filePath: string): Promise<string>
}

export class EdaToolModule implements ToolModule {
  private readonly drawing = new Set<string>()
  readonly name = 'eda'
  readonly tools = EDA_TOOL_DEFINITIONS

  constructor(
    private readonly documents: KicadDocumentService,
    private readonly files: EdaToolFiles,
    private readonly requestOpen: (request: WorkbenchOpenFileRequest) => void,
    private readonly libraries: Pick<KicadSymbolLibraries, 'search'>,
  ) {}

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const filePath = typeof params.filePath === 'string' ? params.filePath : ''
    try {
      return await this.run(toolName, params, context)
    } finally {
      // Documents the Agent opened without a view do not stay in memory (a very large board's
      // parsed tree is about 2 GB); unsaved or under-review documents stay open.
      // A rejected concurrent call must not evict the first writer's clean
      // document while it awaits confirmation or loads the design rules.
      if (filePath && isAbsolute(filePath) && !this.drawing.has(resolve(filePath)))
        this.documents.releaseIdle(filePath)
    }
  }

  private async run(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const filePath = typeof params.filePath === 'string' ? params.filePath : ''
    if (!filePath || !isAbsolute(filePath)) throw new Error('filePath 必须是绝对路径')
    const workspace = context?.trustedWorkspace
    if (!context || workspace?.kind !== 'local') throw new Error('原理图工具只支持本地项目')
    const access = sheetAccess(this.files, {
      trustedWorkspace: workspace,
      ownerDeskFiles: context?.ownerDeskFiles,
    })
    const workspaceKey = workspace.workspaceKey
    const conversationId = context?.conversationId
    const requestOpen = (path: string, board?: BoardActivity) => {
      const request = parseOpenFileRequest({ workspaceKey, path, conversationId, board })
      if (!request) throw new Error('不能在来源项目之外打开文件')
      this.requestOpen(request)
    }
    const runId = context.agentRunId
    const target = context.boardDesign
    if (target && toolName.startsWith('board_')) {
      if (
        !runId ||
        !conversationId ||
        !context.sessionEndSignal ||
        !/\.kicad_pcb$/i.test(filePath) ||
        !parseOpenFileRequest({ workspaceKey, path: filePath, conversationId })
      )
        throw Error('绘板需要当前本地工程的有效运行和板文件')
      context.sessionEndSignal.throwIfAborted()
      if (target.path && target.path !== filePath) throw Error('本轮已绑定另一块板，请另起任务')
      if (target.paused && toolName !== 'board_read')
        throw Error('画布尚未确认上次修改，本轮已停止。请检查板面后继续')
      if (this.drawing.has(filePath)) throw Error('请等待当前绘板操作完成')
    }
    const observeBoard = async (path: string, revision: number) => {
      if (!target) return
      if (target.path && target.path !== path) throw Error('本轮已绑定另一块板，请另起任务')
      target.path = path
      if (target.revision === undefined) await target.bind?.(path)
      target.revision = revision
      target.savedHash = this.documents.savedHash(path)
    }
    const report = (
      path: string,
      revision: number,
      phase: BoardActivity['phase'],
      label: string,
      ticket?: string,
    ) => {
      if (runId && conversationId)
        requestOpen(path, { runId, revision, phase, label: label.slice(0, 240), ticket })
      else if (phase === 'applied' || phase === 'ready') requestOpen(path)
    }
    switch (toolName) {
      case 'workbench_open_file': {
        const safe = await this.files.withAccess(access, () =>
          this.files.assertReadableFile(filePath),
        )
        requestOpen(safe)
        return { opened: safe }
      }
      case 'schematic_read': {
        const snapshot = await this.documents.attach(filePath, access)
        const pages = await this.documents.schematicPages(
          snapshot.path,
          access,
          typeof params.root === 'string' ? params.root : undefined,
        )
        const choices = pages.filter((p) => p.file === snapshot.path)
        const page =
          typeof params.instance === 'string'
            ? choices.find((p) => p.instance === params.instance)
            : choices[0]
        if (!page) throw new Error('此原理图没有指定实例')
        return {
          ...describeSchematic(snapshot.text, snapshot.dirty, page),
          instances: choices.map((p) => ({ instance: p.instance, name: p.name, root: p.root })),
        }
      }
      case 'schematic_edit': {
        const snapshot = await this.documents.attach(filePath, access)
        const pages = await this.documents.schematicPages(
          snapshot.path,
          access,
          typeof params.root === 'string' ? params.root : undefined,
        )
        const choices = pages.filter((p) => p.file === snapshot.path)
        const page =
          typeof params.instance === 'string'
            ? choices.find((p) => p.instance === params.instance)
            : choices.length === 1
              ? choices[0]
              : undefined
        if (!page) throw new Error('请用 schematic_read 查询并指定子图实例')
        if (!parseOpenFileRequest({ workspaceKey, path: snapshot.path, conversationId }))
          throw Error('原理图编辑需要在来源项目中打开文件供审阅')
        const ops = translateEdits(snapshot.text, params.edits, {
          project: basename(page.root, '.kicad_sch'),
          path: page.instance,
        })
        const outcome = await this.documents.editRequest(
          snapshot.path,
          ops,
          'agent',
          snapshot.revision,
          access,
          page,
        )
        requestOpen(snapshot.path)
        return {
          applied: ops.length,
          changed: outcome.changed,
          saved: false,
          note: '改动已在 Studio 原理图中高亮，等待用户审阅；用户按 ⌘S 保存，保存前 KiCad 会校验文件。',
        }
      }
      case 'schematic_search_symbols': {
        const safe = await this.files.withAccess(access, () =>
          this.files.assertReadableFile(filePath),
        )
        const query = typeof params.query === 'string' ? params.query.slice(0, 200) : ''
        if (!query.trim()) throw new Error('query 不能为空')
        return { results: await this.libraries.search(dirname(safe), query, 40) }
      }
      case 'board_read': {
        const snapshot = await this.documents.attach(filePath, access)
        if (
          runId &&
          conversationId &&
          /\.kicad_pcb$/i.test(snapshot.path) &&
          parseOpenFileRequest({ workspaceKey, path: snapshot.path, conversationId })
        ) {
          await observeBoard(snapshot.path, snapshot.revision)
          report(snapshot.path, snapshot.revision, 'ready', '已读取电路板')
        }
        const inspection =
          params.check === true && !snapshot.externalChange
            ? await this.documents.drc(snapshot.path)
            : undefined
        if (inspection) await this.documents.checkDisk(snapshot.path, access)
        const status = {
          revision: snapshot.revision,
          externalChange: snapshot.externalChange,
          diskChanges: snapshot.diskChanges,
          review: snapshot.review?.origin ?? null,
          mixedReview: !!snapshot.mixedReview,
          ...(snapshot.externalChange
            ? { nextAction: '保留草稿，请用户在原标签比较版本。不要关闭或直接覆盖。' }
            : snapshot.review?.origin === 'external'
              ? { nextAction: '外部改动已载入，等待用户审阅。无需重开。' }
              : {}),
          ...(inspection
            ? {
                check:
                  inspection.status === 'ok'
                    ? {
                        status: inspection.status,
                        revision: inspection.revision,
                        kicadVersion: inspection.kicadVersion,
                        errors: inspection.violations.filter((v) => v.severity === 'error').length,
                        unconnected: inspection.unconnected.length,
                        parity: inspection.parity?.length ?? null,
                        sample: [
                          ...inspection.violations,
                          ...inspection.unconnected,
                          ...(inspection.parity ?? []),
                        ]
                          .slice(0, 20)
                          .map((item) => ({
                            description: item.description.slice(0, 300),
                            location: item.items[0],
                          })),
                      }
                    : inspection,
              }
            : {}),
        }
        const assertCurrent = () => {
          if (this.documents.snapshot(snapshot.path).revision !== snapshot.revision)
            throw Error('检查期间板面已变化，请重新调用 board_read')
        }
        assertCurrent()
        if (params.lengths === true) {
          const source = await this.documents.rulesSource(snapshot.path, access)
          assertCurrent()
          const board = this.documents.board(snapshot.path)
          return {
            ...status,
            ...describeBoard(board, this.documents.snapshot(snapshot.path).dirty),
            lengths: [
              ...measureLengths(board, parseBoardRules(source.project, source.dru)).values(),
            ],
            tracks: board.tracks.map((t) => ({
              uuid: t.uuid,
              net: t.net,
              layer: t.layer,
              start: t.start,
              end: t.end,
            })),
          }
        }
        return { ...status, ...describeBoard(this.documents.board(snapshot.path), snapshot.dirty) }
      }
      case 'board_edit':
      case 'board_fill_zones':
      case 'board_update_from_schematic': {
        const snapshot = await this.documents.attach(filePath, access)
        const { path } = snapshot
        let revision = snapshot.revision
        if (snapshot.externalChange || snapshot.review?.origin === 'external')
          throw Error(
            '请先在打开的电路板中处理外部修改，再用 board_read 读取。当前草稿已保留，无需关闭重开。',
          )
        if (
          target &&
          (target.path !== path ||
            target.revision !== revision ||
            target.savedHash !== this.documents.savedHash(path))
        )
          throw Error('请先用 board_read 读取当前板面，存在外部修改时请用户先审阅')
        if (
          !/\.kicad_pcb$/i.test(path) ||
          !parseOpenFileRequest({ workspaceKey, path, conversationId })
        )
          throw new Error('只能修改当前项目的电路板')
        const wait = waitBeforeBoardEdit(context.agentGoal)
        const session = context.sessionEndSignal
        const signal =
          session && context.abortSignal
            ? AbortSignal.any([session, context.abortSignal])
            : (session ?? context.abortSignal)
        if (this.drawing.has(path))
          throw new Error('请等待当前电路板操作完成，再重新读取并逐步提交')
        this.drawing.add(path)
        let completed = 0
        try {
          if (wait) {
            if (!session || !signal || !conversationId || !runId)
              throw new Error('请在 Studio 本地会话中确认开始绘制')
            await this.documents.boardView.start(path, session, signal, (ticket) =>
              report(path, revision, 'waiting', '等待开始绘制', ticket),
            )
          }
          signal?.throwIfAborted()
          const current = wait ? await this.documents.attach(path, access) : snapshot
          signal?.throwIfAborted()
          if (
            current.revision !== revision ||
            current.externalChange ||
            current.text !== snapshot.text
          )
            throw new Error('电路板已变化或存在磁盘冲突，请重新读取')
          const publish = async (next: number, label: string) => {
            if (next === revision) {
              report(path, next, 'unchanged', '本次操作没有改动')
              return
            }
            if (signal && runId && conversationId && !signal.aborted) {
              const reply = await this.documents.boardView.wait('painted', signal, (ticket) =>
                report(path, next, 'applied', label, ticket),
              )
              if (!reply && target) target.paused = true
            } else report(path, next, 'applied', label)
            revision = next
            completed++
            await observeBoard(path, next)
            signal?.throwIfAborted()
            if (target?.paused) throw Error('画布未确认显示，本轮已暂停。已提交的改动请勿重复执行')
          }
          if (toolName === 'board_fill_zones') {
            const result = await this.documents.fillZones(path, 'agent', signal)
            await publish(result.snapshot.revision, '填充覆铜 · ' + result.zones + ' 个铜区')
            return { zones: result.zones, saved: false }
          }
          if (toolName === 'board_update_from_schematic') {
            const result = await this.documents.updateBoardFromSchematic(path, 'agent', signal)
            await publish(
              result.snapshot.revision,
              '从原理图更新 · 新增 ' + result.summary.added.length + ' 个封装',
            )
            return { ...result.summary, saved: false }
          }
          const source = await this.documents.rulesSource(path, access)
          signal?.throwIfAborted()
          if (this.documents.snapshot(path).revision !== revision)
            throw new Error('电路板已变化，请重新读取')
          if (params.atomic === true)
            throw Error('不支持整批覆盖，请按顺序提供 edits，Studio 将逐项执行')
          if (!Array.isArray(params.edits) || !params.edits.length || params.edits.length > 64)
            throw Error('每次应提交 1–64 个绘板动作')
          const rules = parseBoardRules(source.project, source.dru)
          for (const edit of params.edits) {
            const board = this.documents.board(path)
            const ops = translateBoardEdits(board, [edit], rules)
            for (const step of boardEditSteps(ops)) {
              if (completed) {
                const latest = await this.documents.attach(path, access)
                if (
                  latest.revision !== revision ||
                  latest.externalChange ||
                  (target && target.savedHash !== this.documents.savedHash(path))
                )
                  throw Error('执行期间板面已变化，请先重新读取')
              }
              signal?.throwIfAborted()
              const label = boardEditLabel(board, step)
              const outcome = this.documents.edit(path, step, 'agent', revision)
              await publish(outcome.snapshot.revision, label)
            }
          }
          return {
            applied: completed,
            changed: completed > 0,
            saved: false,
            revision,
            note: '改动保留在当前画布，请先审阅并保留，再按 ⌘S 保存。无需关闭或重开标签。',
          }
        } catch (error) {
          report(
            path,
            revision,
            'failed',
            signal?.aborted
              ? '已停止绘制'
              : error instanceof Error
                ? error.message
                : '电路板修改失败',
          )
          if (completed)
            throw Error(
              '已提交 ' +
                completed +
                ' 步并保留草稿，请重新读取后再继续。' +
                (error instanceof Error ? error.message : '本次绘制中断'),
            )
          throw error
        } finally {
          this.drawing.delete(path)
        }
      }
      case 'board_create': {
        if (!filePath.toLowerCase().endsWith('.kicad_pcb'))
          throw new Error('board_create 只新建 .kicad_pcb')
        if (!parseOpenFileRequest({ workspaceKey, path: filePath, conversationId }))
          throw Error('新建电路板需要在来源项目中打开画布')
        if (target) {
          if (target.path) throw Error('本轮已有目标板，不能另建电路板')
          target.path = filePath
        }
        const snapshot = await this.documents.create(filePath, access).catch((error) => {
          if (target && !target.revision) target.path = undefined
          throw error
        })
        await observeBoard(snapshot.path, snapshot.revision)
        report(snapshot.path, snapshot.revision, 'ready', '已新建空板')
        return { created: snapshot.path }
      }
      case 'schematic_create': {
        if (!filePath.toLowerCase().endsWith('.kicad_sch'))
          throw new Error('schematic_create 只新建 .kicad_sch')
        const snapshot = await this.documents.create(filePath, access)
        const request = parseOpenFileRequest({ workspaceKey, path: snapshot.path, conversationId })
        if (!request)
          return {
            created: snapshot.path,
            opened: false,
            note: '原理图已创建，项目外文件未在当前工作台打开。',
          }
        this.requestOpen(request)
        return { created: snapshot.path }
      }
      default:
        throw new Error(`未知原理图工具: ${toolName}`)
    }
  }
}

function describeSchematic(text: string, unsaved: boolean, page: SchematicPageInfo) {
  const schematic = parseKicadSchematic(text, {
    project: basename(page.root, '.kicad_sch'),
    path: page.instance,
  })
  const connectivity = computeConnectivity(schematic)
  const netName = (symbol: SchSymbol, number: string): string | null => {
    const index = connectivity.pinNet.get(`${symbol.uuid}:${number}`)
    return index === undefined
      ? null
      : unescapeKicad(page.nets?.[index]?.name ?? connectivity.nets[index].name)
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
        .map((field) => [field.name, field.name === 'Reference' ? symbol.reference : field.value]),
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
    nets:
      page.nets?.filter((net) => net.pins.length) ??
      connectivity.nets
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
function pointOf(value: Record<string, unknown>): { x: number; y: number } {
  const x = Number(value.x)
  const y = Number(value.y)
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > 100_000 ||
    Math.abs(y) > 100_000
  ) {
    throw new Error('坐标 x、y 必须是 mm 数值')
  }
  return { x, y }
}

export function translateEdits(
  text: string,
  raw: unknown,
  instance?: { project: string; path: string },
): SchematicEditOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('edits 不能为空')
  if (raw.length > 100) throw new Error('一次最多 100 条修改')
  const schematic = parseKicadSchematic(text, instance)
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
        ops.push({
          op: edit.detach === true ? 'move' : 'drag',
          uuids: resolveTargets(edit, false),
          dx,
          dy,
        })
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
      case 'place_symbol': {
        if (typeof edit.libId !== 'string' || !edit.libId.includes(':')) {
          throw new Error('place_symbol 需要 libId（库:符号）')
        }
        ops.push({
          op: 'place_symbol',
          libId: edit.libId,
          symbolText: '',
          at: pointOf(edit),
          ...(typeof edit.angle === 'number' ? { angle: edit.angle } : {}),
          ...(edit.mirror === 'x' || edit.mirror === 'y' ? { mirror: edit.mirror } : {}),
          ...(typeof edit.unit === 'number' ? { unit: edit.unit } : {}),
          ...(typeof edit.ref === 'string' && edit.ref ? { reference: edit.ref } : {}),
          ...(typeof edit.value === 'string' ? { value: edit.value } : {}),
          ...(typeof edit.footprint === 'string' ? { footprint: edit.footprint } : {}),
        })
        break
      }
      case 'add_bus_entry':
        ops.push({
          op: 'add_bus_entry',
          at: pointOf(edit),
          size: pointOf({ x: edit.dx ?? 1.27, y: edit.dy ?? 1.27 }),
        })
        break
      case 'add_bus':
      case 'add_wire': {
        if (!Array.isArray(edit.points) || edit.points.length < 2) {
          throw new Error('add_wire 需要至少两个点 points: [[x, y], …]')
        }
        ops.push({
          op: 'add_wire',
          ...(edit.op === 'add_bus' ? { kind: 'bus' as const } : {}),
          points: edit.points.map((point) => {
            const [x, y] = Array.isArray(point) ? point : [NaN, NaN]
            return pointOf({ x, y })
          }),
        })
        break
      }
      case 'add_hierarchical_label':
      case 'add_label': {
        if (typeof edit.text !== 'string' || !edit.text.trim())
          throw new Error('add_label 需要 text')
        ops.push({
          op: 'add_label',
          text: edit.text,
          at: pointOf(edit),
          ...(typeof edit.angle === 'number' ? { angle: edit.angle } : {}),
          kind:
            edit.op === 'add_hierarchical_label'
              ? 'hierarchical_label'
              : edit.global === true
                ? 'global_label'
                : 'label',
        })
        break
      }
      case 'add_no_connect':
        ops.push({ op: 'add_no_connect', at: pointOf(edit) })
        break
      default:
        throw new Error(`不支持的修改：${String(edit.op)}`)
    }
  }
  return ops
}

function describeBoard(board: KicadBoard, unsaved: boolean) {
  const connectivity = computeBoardConnectivity(board)
  return {
    unsaved,
    units: 'mm（Y 轴向下）',
    outline: boardBounds(board),
    layers: board.layers.filter((layer) => layer.name.endsWith('.Cu')).map((layer) => layer.name),
    footprintCount: board.footprints.length,
    footprints: board.footprints.slice(0, MAX_SYMBOLS).map((footprint) => {
      const size = footprintExtent(footprint)
      return {
        uuid: footprint.uuid,
        ref: footprint.reference,
        value: footprint.value,
        footprint: footprint.libId,
        side: footprint.layer === 'B.Cu' ? 'bottom' : 'top',
        at: footprint.at,
        angle: footprint.angle,
        size,
        pads: footprint.pads
          .filter((pad) => pad.number)
          .map((pad) => ({
            number: pad.number,
            net: pad.net || null,
            at: footprintToBoard(footprint, pad.at),
          })),
      }
    }),
    tracks: board.tracks.length,
    ratsnest: connectivity.ratsnest.slice(0, 500).map((line) => ({
      net: line.net,
      from: line.fromPad,
      to: line.toPad,
    })),
    ratsnestCount: connectivity.ratsnest.length,
  }
}

function footprintExtent(footprint: PcbFootprint): { width: number; height: number } {
  const points = footprint.pads.map((pad) => pad.at)
  for (const graphic of footprint.graphics) {
    if (graphic.layer.endsWith('CrtYd')) points.push(...graphic.points)
  }
  if (!points.length) return { width: 0, height: 0 }
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)
  return {
    width: Math.round((Math.max(...xs) - Math.min(...xs)) * 100) / 100,
    height: Math.round((Math.max(...ys) - Math.min(...ys)) * 100) / 100,
  }
}

function boardEditLabel(board: KicadBoard, ops: BoardEditOp[]): string {
  if (ops.length !== 1) return '整批修改 · ' + ops.length + ' 项'
  const op = ops[0]
  const ref = (id: string) => board.footprints.find((fp) => fp.uuid === id)?.reference ?? '封装'
  switch (op.op) {
    case 'move_footprint':
      return '摆放 ' + ref(op.uuids[0])
    case 'rotate_footprint':
      return '旋转 ' + ref(op.uuid)
    case 'flip_footprint':
      return '换面 ' + ref(op.uuid)
    case 'set_footprint_field':
      return '更新 ' + ref(op.uuid) + ' 字段'
    case 'delete_board_items':
      return '移除板上对象'
    case 'add_board_outline':
      return '绘制板框 · ' + op.width + ' × ' + op.height + ' mm'
    case 'add_route':
      return '布线 ' + op.net + (op.vias.length ? ' · ' + op.vias.length + ' 个过孔' : '')
    case 'add_zone':
      return '绘制铜区 ' + op.net
    default:
      return '更新电路板'
  }
}

export function translateBoardEdits(
  source: string | KicadBoard,
  raw: unknown,
  rules: BoardRules = parseBoardRules(null, null),
): BoardEditOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('edits 不能为空')
  if (raw.length > 200) throw new Error('一次最多 200 条修改')
  const board = typeof source === 'string' ? parseKicadBoard(source) : source
  const target = (edit: Record<string, unknown>): PcbFootprint => {
    const found =
      typeof edit.uuid === 'string' && edit.uuid
        ? board.footprints.find((footprint) => footprint.uuid === edit.uuid)
        : board.footprints.find(
            (footprint) => footprint.reference === String(edit.ref ?? '').trim(),
          )
    if (!found) throw new Error(`电路板上没有封装 ${String(edit.ref ?? edit.uuid ?? '')}`)
    return found
  }
  const knownNet = (value: unknown): string => {
    const net = typeof value === 'string' ? value : ''
    if (!net || !board.nets.includes(net)) {
      throw new Error(
        `电路板上没有网络 ${net || '（空）'}；可用网络：${board.nets.slice(0, 60).join('、')}`,
      )
    }
    return net
  }
  const number = (value: unknown, name: string): number => {
    const parsed = Number(value)
    if (!Number.isFinite(parsed) || Math.abs(parsed) > 100_000)
      throw new Error(`${name} 必须是 mm 数值`)
    return parsed
  }
  return raw.flatMap((value): BoardEditOp | BoardEditOp[] => {
    if (typeof value !== 'object' || value === null) throw new Error('每条修改必须是对象')
    const edit = value as Record<string, unknown>
    switch (edit.op) {
      case 'move': {
        const footprint = target(edit)
        const dx =
          edit.x !== undefined ? number(edit.x, 'x') - footprint.at.x : number(edit.dx ?? 0, 'dx')
        const dy =
          edit.y !== undefined ? number(edit.y, 'y') - footprint.at.y : number(edit.dy ?? 0, 'dy')
        // Tracks on its pads follow unless the Agent asks to detach them.
        return {
          op: 'move_footprint',
          uuids: [footprint.uuid],
          dx,
          dy,
          ...(edit.detach === true ? { detach: true } : {}),
        }
      }
      case 'rotate':
        return {
          op: 'rotate_footprint',
          uuid: target(edit).uuid,
          ...(edit.degrees !== undefined ? { degrees: number(edit.degrees, 'degrees') } : {}),
        }
      case 'flip':
        return { op: 'flip_footprint', uuid: target(edit).uuid }
      case 'set_field': {
        const field = edit.field === 'Reference' || edit.field === 'Value' ? edit.field : null
        if (!field || typeof edit.value !== 'string')
          throw new Error('set_field 需要 field（Reference/Value）和 value')
        return { op: 'set_footprint_field', uuid: target(edit).uuid, field, value: edit.value }
      }
      case 'delete': {
        if (
          typeof edit.uuid === 'string' &&
          edit.uuid &&
          !board.footprints.some((fp) => fp.uuid === edit.uuid)
        ) {
          return { op: 'delete_board_items', uuids: [edit.uuid] }
        }
        return { op: 'delete_board_items', uuids: [target(edit).uuid] }
      }
      case 'route_diff_pair': {
        if (raw.length !== 1) throw new Error('差分对使用当前铜几何，请单独提交该编辑')
        const point = (v: unknown) => {
          if (!Array.isArray(v) || v.length !== 2) throw new Error('需要 [x,y]')
          return { x: number(v[0], 'x'), y: number(v[1], 'y') }
        }
        const net = knownNet(edit.net)
        let layer = String(edit.layer ?? 'F.Cu')
        const start = resolvePairStart(board, net, point(edit.start), layer)
        if (!Array.isArray(edit.legs) || !edit.legs.length || edit.legs.length > 100)
          throw new Error('legs 需要 1–100 个拐点')
        const legs: PairLeg[] = edit.legs.map((rawLeg) => {
          if (!rawLeg || typeof rawLeg !== 'object') throw new Error('拐点格式错误')
          const end = point(rawLeg.end)
          const leg = {
            end,
            layer,
            via: rawLeg.via === true,
            port: rawLeg.pad === true ? resolvePairStart(board, net, end, layer) : undefined,
          }
          if (leg.via) layer = layer === 'F.Cu' ? 'B.Cu' : 'F.Cu'
          return leg
        })
        return planPair(board, rules, { net, start, legs }).ops
      }
      case 'tune_length': {
        if (raw.length !== 1) throw new Error('调长度使用当前网络长度，请单独提交该编辑')
        const track = board.tracks.find((t) => t.uuid === edit.uuid)
        const row = track && measureLengths(board, rules).get(track.net)
        if (!track || !row) throw new Error('请选择有网络的走线')
        return meander(
          board,
          rules,
          track,
          { x: number(edit.x, 'x'), y: number(edit.y, 'y') },
          row.total,
          edit.target === undefined ? row.target : number(edit.target, 'target'),
        ).op
      }
      case 'route': {
        const net = knownNet(edit.net)
        const point = (value: unknown): { x: number; y: number } => {
          const [x, y] = Array.isArray(value) ? value : [NaN, NaN]
          return { x: number(x, 'x'), y: number(y, 'y') }
        }
        if (!Array.isArray(edit.segments) || edit.segments.length === 0) {
          throw new Error('route 需要 segments: [{layer, points: [[x, y], …]}]')
        }
        const runs = edit.segments.map((segment) => {
          const run = segment as { layer?: unknown; points?: unknown }
          if (
            typeof run.layer !== 'string' ||
            !Array.isArray(run.points) ||
            run.points.length < 2
          ) {
            throw new Error('每段走线需要 layer 和至少两个点')
          }
          return { layer: run.layer, points: run.points.map(point) }
        })
        const width = edit.width !== undefined ? number(edit.width, 'width') : 0.25
        const vias = (Array.isArray(edit.vias) ? edit.vias : []).map((at) => ({
          at: point(at),
          size: 0.6,
          drill: 0.3,
        }))
        return { op: 'add_route', net, width, runs, vias }
      }
      case 'add_zone': {
        const net = knownNet(edit.net)
        if (typeof edit.layer !== 'string') throw new Error('add_zone 需要 layer（如 B.Cu）')
        let outline: Array<{ x: number; y: number }>
        if (Array.isArray(edit.outline) && edit.outline.length >= 3) {
          outline = edit.outline.map((value) => {
            const [x, y] = Array.isArray(value) ? value : [NaN, NaN]
            return { x: number(x, 'x'), y: number(y, 'y') }
          })
        } else {
          const bounds = boardBounds(board)
          if (!bounds) throw new Error('电路板还没有板框，请给出 outline 或先 add_outline')
          outline = [
            { x: bounds.minX + 0.5, y: bounds.minY + 0.5 },
            { x: bounds.maxX - 0.5, y: bounds.minY + 0.5 },
            { x: bounds.maxX - 0.5, y: bounds.maxY - 0.5 },
            { x: bounds.minX + 0.5, y: bounds.maxY - 0.5 },
          ]
        }
        return { op: 'add_zone', net, layer: edit.layer, outline }
      }
      case 'add_outline':
        return {
          op: 'add_board_outline',
          x: number(edit.x ?? 100, 'x'),
          y: number(edit.y ?? 80, 'y'),
          width: number(edit.width, 'width'),
          height: number(edit.height, 'height'),
        }
      default:
        throw new Error(`不支持的修改：${String(edit.op)}`)
    }
  })
}
