import { bindIpcParser, bindNoArgsIpc } from './contract'
import { isExternalToolId, type ExternalToolId } from '../external-tools'
import { runtimeComponentsIpc, type RuntimeResourceComponentId } from './runtime-components'

import { openCodeActionSchema, type OpenCodeAction } from '../opencode'
export const runtimeComponentsIpcContracts = {
  openCode: bindIpcParser(runtimeComponentsIpc.openCode, (args): [OpenCodeAction] => {
    const input = openCodeActionSchema.safeParse(args[0])
    if (args.length !== 1 || !input.success) throw Error('OpenCode 参数无效')
    return [input.data]
  }),
  getManagedClaudeStatus: bindNoArgsIpc(runtimeComponentsIpc.getManagedClaudeStatus),
  checkManagedClaude: bindNoArgsIpc(runtimeComponentsIpc.checkManagedClaude),
  installManagedClaude: bindNoArgsIpc(runtimeComponentsIpc.installManagedClaude),
  repairManagedClaude: bindNoArgsIpc(runtimeComponentsIpc.repairManagedClaude),
  uninstallManagedClaude: bindNoArgsIpc(runtimeComponentsIpc.uninstallManagedClaude),
  getManagedClaudeSdkStatus: bindNoArgsIpc(runtimeComponentsIpc.getManagedClaudeSdkStatus),
  checkManagedClaudeSdk: bindNoArgsIpc(runtimeComponentsIpc.checkManagedClaudeSdk),
  installManagedClaudeSdk: bindNoArgsIpc(runtimeComponentsIpc.installManagedClaudeSdk),
  repairManagedClaudeSdk: bindNoArgsIpc(runtimeComponentsIpc.repairManagedClaudeSdk),
  uninstallManagedClaudeSdk: bindNoArgsIpc(runtimeComponentsIpc.uninstallManagedClaudeSdk),
  listRuntimeResources: bindNoArgsIpc(runtimeComponentsIpc.listRuntimeResources),
  checkRuntimeResource: bindIpcParser(
    runtimeComponentsIpc.checkRuntimeResource,
    parseRuntimeResourceId,
  ),
  installRuntimeResource: bindIpcParser(
    runtimeComponentsIpc.installRuntimeResource,
    parseRuntimeResourceId,
  ),
  cancelRuntimeResourceInstall: bindIpcParser(
    runtimeComponentsIpc.cancelRuntimeResourceInstall,
    parseRuntimeResourceId,
  ),
  repairRuntimeResource: bindIpcParser(
    runtimeComponentsIpc.repairRuntimeResource,
    parseRuntimeResourceId,
  ),
  uninstallRuntimeResource: bindIpcParser(
    runtimeComponentsIpc.uninstallRuntimeResource,
    parseRuntimeResourceId,
  ),
  listExternalTools: bindNoArgsIpc(runtimeComponentsIpc.listExternalTools),
  checkExternalTool: bindIpcParser(runtimeComponentsIpc.checkExternalTool, parseExternalToolId),
  chooseExternalToolPath: bindIpcParser(
    runtimeComponentsIpc.chooseExternalToolPath,
    parseExternalToolId,
  ),
  openExternalToolWebsite: bindIpcParser(
    runtimeComponentsIpc.openExternalToolWebsite,
    parseExternalToolId,
  ),
  installExternalTool: bindIpcParser(runtimeComponentsIpc.installExternalTool, parseExternalToolId),
  cancelExternalToolInstall: bindIpcParser(
    runtimeComponentsIpc.cancelExternalToolInstall,
    parseExternalToolId,
  ),
  uninstallExternalTool: bindIpcParser(
    runtimeComponentsIpc.uninstallExternalTool,
    parseExternalToolId,
  ),
} as const

function parseExternalToolId(args: unknown[]): [toolId: ExternalToolId] {
  if (args.length !== 1 || !isExternalToolId(args[0])) throw new Error('外部工具 ID 不在允许目录')
  return [args[0]]
}

function parseRuntimeResourceId(args: unknown[]): [componentId: RuntimeResourceComponentId] {
  if (args.length !== 1) throw new Error('Runtime 资源操作需要一个组件 ID')
  const componentId = args[0]
  if (
    componentId !== 'occt-runtime' &&
    componentId !== 'scrcpy-server' &&
    componentId !== 'kokoro-tts-model' &&
    componentId !== 'xasr-zh-en-model' &&
    componentId !== 'agent-device-android-helpers' &&
    componentId !== 'wechat-readonly' &&
    componentId !== 'proxy-core-mihomo' &&
    componentId !== 'cclink-tim-sdk'
  ) {
    throw new Error('Runtime 资源组件 ID 不在允许目录')
  }
  return [componentId]
}
