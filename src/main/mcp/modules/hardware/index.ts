import type { FileService } from '../../../fs/file-service'
import type { ToolDefinition, ToolModule, ToolExecutionContext } from '../../types'
import type { HardwareService } from '../../../hardware/hardware-service'

const HARDWARE_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'hardware_scan_project',
    description:
      '扫描当前硬件项目目录，识别原理图、PCB/FPC 源工程、Gerber、BOM、坐标、结构件和 datasheet，并返回项目摘要与风险。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: {
          type: 'string',
          description: '本地工作空间路径。',
        },
      },
      required: ['workspacePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'hardware_inspect_production_package',
    description:
      '检查硬件项目生产包是否适合 PCB/FPC 打样或嘉立创报价，重点检查 Gerber、BOM 和坐标文件。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: {
          type: 'string',
          description: '本地工作空间路径。',
        },
      },
      required: ['workspacePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'hardware_write_production_report',
    description:
      '检查硬件项目生产包，并将结构化检查结果写入项目 hardware/reports 目录下的 Markdown 报告。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: {
          type: 'string',
          description: '本地工作空间路径。',
        },
      },
      required: ['workspacePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'hardware_prepare_fpc_shape_context',
    description:
      '准备“让 AI 带我调整 FPC 排线形状”的只读上下文包，包含外形层候选摘要、结构件预览/尺寸状态、缺失的装配对齐问题和下一步建议。不修改任何文件。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: {
          type: 'string',
          description: '本地硬件项目工作空间路径。',
        },
      },
      required: ['workspacePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'hardware_read_gerber_layer_geometry',
    description:
      '读取 Gerber zip 内指定层的几何线段，用于判断 FPC/PCB 外形、尺寸和可视化轮廓。当前支持常见线段和圆弧近似，不是完整 DRC。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: {
          type: 'string',
          description: '本地工作空间路径。',
        },
        packagePath: {
          type: 'string',
          description: 'Gerber zip 文件路径，必须位于 workspacePath 内。',
        },
        entry: {
          type: 'string',
          description: 'zip 内的 Gerber 层条目名，例如 Edge_Cuts.gm1。',
        },
      },
      required: ['workspacePath', 'packagePath', 'entry'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'hardware_read_schematic_netlist',
    description:
      '读取 Altium 原理图（.SchDoc）本页的结构化事实：每个元件的位号、Comment、封装、可见参数，每个引脚所接网络，每条网络的全部引脚，以及图纸上的注释文字（如输出电压公式）。数据直接取自源文件字段，不受图面文字重叠影响；只读，不修改文件。核对分压、滤波、连接关系或注释是否与实际位号一致时使用。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: {
          type: 'string',
          description: '本地工作空间路径。',
        },
        filePath: {
          type: 'string',
          description: '原理图 .SchDoc 的绝对路径，必须位于 workspacePath 内。',
        },
      },
      required: ['workspacePath', 'filePath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
]

export class HardwareToolModule implements ToolModule {
  readonly name = 'hardware'
  readonly tools = HARDWARE_TOOL_DEFINITIONS

  constructor(
    private readonly hardwareService: HardwareService,
    private readonly files?: FileService,
  ) {}

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const trusted = context?.trustedWorkspace
    if (context?.workspaceAccess && trusted?.kind !== 'local') throw Error('缺少受信工作目录')
    const requested = typeof params.workspacePath === 'string' ? params.workspacePath : ''
    const workspacePath =
      context?.workspaceAccess && trusted?.kind === 'local' ? trusted.rootPath : requested
    if (requested !== workspacePath) throw Error('硬件工具仅允许当前任务工作目录')
    if (!workspacePath) throw new Error('缺少 workspacePath')

    switch (toolName) {
      case 'hardware_scan_project':
        return this.hardwareService.scanWorkspace(workspacePath)
      case 'hardware_inspect_production_package':
        return this.hardwareService.inspectProductionPackage(workspacePath)
      case 'hardware_write_production_report':
        if (trusted?.kind === 'local') {
          const files = this.files
          if (!files) throw Error('本机文件服务未就绪')
          return files.withAccess(
            { trustedWorkspace: trusted, ownerDeskFiles: context?.ownerDeskFiles },
            () => this.hardwareService.writeProductionReportMarkdown(workspacePath, files),
          )
        }
        return this.hardwareService.writeProductionReportMarkdown(workspacePath)
      case 'hardware_prepare_fpc_shape_context':
        return this.hardwareService.prepareFpcShapeContext(workspacePath)
      case 'hardware_read_gerber_layer_geometry': {
        const packagePath = typeof params.packagePath === 'string' ? params.packagePath : ''
        const entry = typeof params.entry === 'string' ? params.entry : ''
        if (!packagePath) throw new Error('缺少 packagePath')
        if (!entry) throw new Error('缺少 entry')
        return this.hardwareService.readGerberLayerGeometry(workspacePath, packagePath, entry)
      }
      case 'hardware_read_schematic_netlist': {
        const filePath = typeof params.filePath === 'string' ? params.filePath : ''
        if (!filePath) throw new Error('缺少 filePath')
        return this.hardwareService.readSchematicNetlist(workspacePath, filePath)
      }
      default:
        throw new Error(`未知硬件工具: ${toolName}`)
    }
  }
}
