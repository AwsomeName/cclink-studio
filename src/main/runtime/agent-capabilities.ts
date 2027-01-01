import type {
  AgentCapabilityStatus,
  AgentToolModuleStatus,
  AgentToolRisk,
} from '../../shared/ipc/agent'
import type { CclinkStudioRuntimeState } from './app-runtime'
import { sanitizeCapabilityReason } from './capability-registry'

const MODULE_CATALOG: Record<string, { label: string; description: string }> = {
  browser: { label: '浏览器自动化', description: '读取和操作内嵌浏览器、页面、下载与网络请求。' },
  editor: { label: '编辑器与文件', description: '读取目录和文档，并写入、追加、插入或保存内容。' },
  'kaggle-compute': {
    label: 'Kaggle GPU',
    description: '查询周配额与日志，提交私有离线任务、取回结果和清理云端资源。',
  },
  'modal-compute': { label: 'Modal GPU', description: '按项目和工作区估算、运行并回收短任务。' },
  'cloud-storage': {
    label: 'Google Drive 云盘',
    description:
      '查询 Google Drive 连接、容量与文件，绑定项目目录、核对 Colab 路径、上传、按需下载文件、控制传输，核验后移入本机废纸篓或单独回收云端文件。',
  },
  'colab-compute': {
    label: 'Google Colab GPU',
    description: '查询 CU、管理云端实例并运行工作空间脚本。',
  },
  local_backend: {
    label: '本地后端',
    description: '识别和管理随项目运行的本地 Node 服务，查询状态及脱敏日志。',
  },
  'cloud-services': {
    label: '项目云服务',
    description:
      '查询服务或提出部署建议。完全访问可发现和关联资源、提交已适配 Worker 的部署与回滚。',
  },
  'data-source': {
    label: '数据源',
    description: '查询本机配置的数据源、集合和记录。完全访问可保存和更新本地查询定义。',
  },
  hardware: { label: '硬件工作区', description: '管理硬件项目结构、生产资料和工程工作流。' },
  cad: { label: 'CAD', description: '检测、转换和检查 STEP/STP 等结构件模型。' },
  meshy: { label: 'Meshy 3D', description: '通过 Meshy 生成、查询并保存 3D 资产。' },
  'image-generation': {
    label: 'Markdown 自动配图',
    description: '根据用户明确要求生成图片，保存到文档资源目录并插入 Markdown。',
  },
  android: {
    label: 'Android 真机',
    description: '通过 ADB 操作已连接的自有真机，完全访问可执行设备命令。',
  },
  'agent-device': { label: '设备语义操作', description: '基于界面快照执行语义点击、输入和滑动。' },
  'web-affairs': {
    label: '网页事务',
    description: '读取事务事实、记录办理证据并提出待用户确认的流程变更。',
  },
  'web-search': {
    label: '联网搜索',
    description:
      '搜索公开网页、读取网页正文。只读，搜索词和网址会发给所选搜索服务；绑定可视浏览器的任务不提供。',
  },
  agy: {
    label: 'agy 委派',
    description:
      '会话 Agent 可把任务委派给本机 Antigravity CLI（agy）：能读写当前项目文件夹、在项目目录运行命令，内容会发往 Antigravity 云端。关闭后会话不再提供该工具。',
  },
  'food-purchase': {
    label: '食物采购记录',
    description: '在“我的空间”会话里查看、添加和修改「饮食」页的食物采购记录（食物采购.md）。',
  },
  'scheduled-task': {
    label: '定时任务',
    description: '查询当前工作空间的定时任务、运行状态和历史。完全访问可管理任务和运行。',
  },
  'studio-session': {
    label: '新建与委派项目会话',
    description:
      '允许当前会话在所属本地项目里按用户要求新开会话窗口、预填草稿、委派任务、追问、读取、等待或中断普通会话。',
  },
}

const CAPABILITY_LABELS: Record<AgentCapabilityStatus['name'], string> = {
  'agent-backend': 'Agent',
  browser: 'Browser',
  editor: 'Editor',
  terminal: 'Terminal',
  android: 'Android',
  'agent-device': 'Device AI',
  meshy: 'Meshy',
  'image-generation': 'Image Generation',
  'data-source': 'Data Source',
  hardware: 'Hardware',
  cad: 'CAD',
  cclink: 'CCLink',
  'scheduled-task': 'Scheduled Tasks',
  'cloud-storage': 'Google Drive 云盘',
  mcp: 'MCP',
}

const CAPABILITY_ORDER: AgentCapabilityStatus['name'][] = [
  'agent-backend',
  'cloud-storage',
  'mcp',
  'editor',
  'scheduled-task',
  'terminal',
  'browser',
  'android',
  'agent-device',
  'meshy',
  'image-generation',
  'data-source',
  'hardware',
  'cad',
]

export function getAgentCapabilities(runtime: CclinkStudioRuntimeState): AgentCapabilityStatus[] {
  return CAPABILITY_ORDER.map((name) => {
    let snapshot = runtime.capabilities.get(name)
    if (name === 'agent-backend' && runtime.agentRuntimeStateStore?.recoveryWarning) {
      const warning = sanitizeCapabilityReason(runtime.agentRuntimeStateStore.recoveryWarning)
      snapshot = { ...snapshot, reason: [snapshot.reason, warning].filter(Boolean).join(' · ') }
    }
    if (name === 'android' && snapshot.state !== 'failed') {
      snapshot =
        runtime.activeDeviceManager?.getSource() === 'physical'
          ? { name, state: 'ready', updatedAt: snapshot.updatedAt }
          : {
              name,
              state: 'unavailable',
              reason: '未连接用户真机',
              updatedAt: snapshot.updatedAt,
            }
    }
    if (name === 'scheduled-task' && snapshot.state !== 'failed') {
      const runtimeStatus = runtime.scheduledTaskService?.getRuntimeStatus()
      snapshot = runtimeStatus
        ? runtimeStatus.state === 'degraded'
          ? {
              name,
              state: 'degraded',
              reason: runtimeStatus.lastError?.message ?? '定时任务 Runtime 已降级',
              updatedAt: snapshot.updatedAt,
            }
          : { name, state: 'ready', updatedAt: snapshot.updatedAt }
        : {
            name,
            state: 'unavailable',
            reason: '定时任务服务未就绪',
            updatedAt: snapshot.updatedAt,
          }
    }
    return {
      name,
      label: CAPABILITY_LABELS[name],
      state: snapshot.state,
      available: snapshot.state === 'ready',
      ...(snapshot.reason ? { reason: snapshot.reason } : {}),
      updatedAt: snapshot.updatedAt,
    }
  })
}

export function getAgentToolModules(runtime: CclinkStudioRuntimeState): AgentToolModuleStatus[] {
  const modules = runtime.toolHost?.getRegisteredModules() ?? []
  return modules.map((module) => {
    const catalog = MODULE_CATALOG[module.name] ?? {
      label: module.name,
      description: 'CCLink Studio 内置工具模块。',
    }
    const availability = getModuleAvailability(module.name, runtime)
    return {
      id: module.name,
      label: catalog.label,
      description: catalog.description,
      enabled: module.enabled,
      available: availability.available,
      ...(availability.reason ? { reason: availability.reason } : {}),
      toolCount: module.tools.length,
      tools: module.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        risk: getToolRisk(tool.annotations),
      })),
    }
  })
}

function getToolRisk(annotations: {
  readOnlyHint: boolean
  destructiveHint: boolean
}): AgentToolRisk {
  if (annotations.destructiveHint) return 'destructive'
  return annotations.readOnlyHint ? 'read' : 'write'
}

function getModuleAvailability(
  moduleName: string,
  runtime: CclinkStudioRuntimeState,
): { available: boolean; reason?: string } {
  const capabilityName = moduleName as AgentCapabilityStatus['name']
  if (capabilityName in CAPABILITY_LABELS) {
    const snapshot = runtime.capabilities.get(capabilityName)
    if (snapshot.state === 'failed') return { available: false, reason: snapshot.reason }
  }
  switch (moduleName) {
    case 'kaggle-compute':
      return runtime.kaggleCompute
        ? { available: true }
        : { available: false, reason: 'Kaggle 服务未就绪' }
    case 'browser':
      if (runtime.playwrightBridge?.onDemand) {
        return runtime.browserManager && runtime.playwrightBridge.availableOnDemand
          ? { available: true }
          : { available: false, reason: '浏览器按需接管不可用' }
      }
      return runtime.browserManager && runtime.playwrightBridge
        ? { available: true }
        : { available: false, reason: '浏览器自动化未连接' }
    case 'editor':
      return runtime.editorModule && runtime.fileService
        ? { available: true }
        : { available: false, reason: '编辑器或文件服务未就绪' }
    case 'local_backend':
      return runtime.localBackends && process.platform === 'darwin'
        ? { available: true }
        : { available: false, reason: '本地后端仅支持 macOS 普通本地项目' }
    case 'cloud-services':
      return runtime.cloudService
        ? { available: true }
        : { available: false, reason: '云服务未就绪' }
    case 'data-source':
      return runtime.dataSourceService
        ? { available: true }
        : { available: false, reason: '数据源服务未就绪' }
    case 'hardware':
      return runtime.hardwareService
        ? { available: true }
        : { available: false, reason: '硬件服务未就绪' }
    case 'eda':
      return runtime.kicadDocuments && runtime.fileService
        ? { available: true }
        : { available: false, reason: '原理图文档服务未就绪' }
    case 'cad':
      return runtime.cadConversionService && runtime.cadModificationService
        ? { available: true }
        : { available: false, reason: 'CAD 服务未就绪' }
    case 'meshy':
      return runtime.meshyService
        ? { available: true }
        : { available: false, reason: 'Meshy 服务未就绪' }
    case 'image-generation': {
      const providers = runtime.imageGenerationService?.getStatus() ?? []
      const configured = providers.find((item) => item.configured)
      return configured
        ? { available: true }
        : {
            available: false,
            reason:
              providers
                .map((provider) => provider.reason)
                .filter(Boolean)
                .join('；') || '图片生成服务未就绪',
          }
    }
    case 'android':
      return runtime.activeDeviceManager?.getSource() === 'physical'
        ? { available: true }
        : { available: false, reason: '未连接 Android 真机' }
    case 'agent-device':
      return runtime.agentDeviceManager?.isAvailable()
        ? { available: true }
        : { available: false, reason: '设备语义层不可用' }
    case 'web-search': {
      const status = runtime.webSearchService?.getStatus()
      if (!status) return { available: false, reason: '联网搜索服务未就绪' }
      return status.state === 'ready'
        ? { available: true }
        : {
            available: false,
            reason:
              status.state === 'disabled'
                ? '去“模型与服务 · 联网搜索”启用'
                : (status.reason ?? '联网搜索不可用'),
          }
    }
    case 'web-affairs':
      return runtime.webAffairService
        ? { available: true }
        : { available: false, reason: '事务服务未就绪' }
    case 'scheduled-task': {
      const status = runtime.scheduledTaskService?.getRuntimeStatus()
      if (!status) return { available: false, reason: '定时任务服务未就绪' }
      if (status.state === 'degraded') {
        return {
          available: false,
          reason: status.lastError?.message ?? '定时任务 Runtime 已降级',
        }
      }
      return { available: true }
    }
    default:
      return { available: true }
  }
}
