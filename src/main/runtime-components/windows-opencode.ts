import { join } from 'node:path'
import type { ModelConnection, ModelSelection } from '../../shared/model-connections'
import pin from './windows-opencode.json'

/**
 * Windows 安装包自带 OpenCode，用户不必访问 GitHub。版本和校验值与
 * scripts/package-windows.mjs 共用同一份登记，程序随 Studio 一起更新。
 */
export const windowsReleases = [pin]
export const bundledOpenCode = () => join(process.resourcesPath ?? '', 'opencode', 'opencode.exe')

/** 与用户自己的 OpenCode 配置隔离，只补上 Windows 程序启动必需的系统变量。 */
export function windowsOpenCodeEnvironment(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
  const system = root + '\\System32'
  return {
    PATH: [system, root, system + '\\Wbem', system + '\\WindowsPowerShell\\v1.0'].join(';'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    SystemRoot: root,
    SystemDrive: env.SystemDrive ?? 'C:',
    WINDIR: root,
    COMSPEC: system + '\\cmd.exe',
    USERPROFILE: home,
    APPDATA: join(home, 'config'),
    LOCALAPPDATA: join(home, 'data'),
    TEMP: join(home, 'tmp'),
    TMP: join(home, 'tmp'),
  }
}

/** Windows 默认使用 OpenCode：第一把可用密钥保存后直接成为默认连接，不再要求逐项关联。 */
export function firstWindowsBinding(
  items: ModelConnection[],
  models: string[],
  generation: string,
  platform: NodeJS.Platform = process.platform,
): (Pick<ModelSelection, 'model' | 'effort' | 'generation'> & { preferred: true }) | undefined {
  const model = models.find((id) => id.includes('flash')) ?? models[0]
  if (platform !== 'win32' || !model || items.some((item) => item.bindings.opencode?.preferred))
    return
  return { model, effort: 'default', generation, preferred: true }
}
