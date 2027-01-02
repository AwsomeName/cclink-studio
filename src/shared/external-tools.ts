/**
 * Third-party programs Studio uses but does not ship: one fixed catalog, detected by the main
 * process and shown by the same card in settings and wherever a feature needs the tool.
 */

export const EXTERNAL_TOOL_IDS = [
  'codex',
  'codexhost',
  'agy',
  'git',
  'wrangler',
  'ffmpeg',
  'freecad',
  'blender',
  'bambu-studio',
  'kicad',
  'freerouting',
  'adb',
] as const

export type ExternalToolId = (typeof EXTERNAL_TOOL_IDS)[number]

export interface ExternalToolInfo {
  id: ExternalToolId
  name: string
  purpose: string
  /** Official download page; opened by the main process, never a renderer-supplied URL. */
  website: string
  /** One command the user can copy and run themselves; Studio never runs it. */
  installCommand?: string
  /** Detection and install guidance follow the active local workspace. */
  projectDependency?: boolean
  /** Studio keeps a user-chosen executable for this tool (only FreeCAD has an owner for it). */
  pathConfigurable: boolean
  /**
   * Studio can download the official, pinned build and install it without an admin password
   * (apps into `~/Applications`, command-line tools into Studio's own folder). The URL, checksum
   * and publisher stay in the main process catalog.
   */
  oneClickInstall?: { version: string; sizeBytes: number }
  /** Studio can open the operating system's own installer (Git: Apple's Command Line Tools). */
  systemInstall?: { label: string }
}

export const EXTERNAL_TOOLS: Record<ExternalToolId, ExternalToolInfo> = {
  codex: {
    id: 'codex',
    name: 'Codex',
    purpose: '本地默认 Agent',
    website: 'https://developers.openai.com/codex/cli',
    installCommand: 'npm install -g @openai/codex',
    pathConfigurable: false,
  },
  codexhost: {
    id: 'codexhost',
    name: 'CodexHost',
    purpose: '共享本机 Codex 桌面，供其他电脑连接。包含独立运行环境，安装不会开启远程访问。',
    website: 'https://github.com/BytePioneer-AI/codex-host',
    pathConfigurable: false,
    oneClickInstall: { version: '0.55.0', sizeBytes: 92_374_654 },
  },
  agy: {
    id: 'agy',
    name: 'Antigravity CLI（agy）',
    purpose: '可选的本地 Agent',
    website: 'https://antigravity.google/',
    pathConfigurable: false,
  },
  git: {
    id: 'git',
    name: 'Git',
    purpose: '项目同步、备份和文章来源',
    website: 'https://git-scm.com/downloads',
    installCommand: 'xcode-select --install',
    pathConfigurable: false,
    systemInstall: { label: '安装 Apple 命令行工具' },
  },
  wrangler: {
    id: 'wrangler',
    name: 'Cloudflare Wrangler',
    purpose: 'Workers、Pages 和 D1 命令行工具。请在当前项目根目录运行安装命令。',
    website: 'https://developers.cloudflare.com/workers/wrangler/install-and-update/',
    projectDependency: true,
    pathConfigurable: false,
  },
  ffmpeg: {
    id: 'ffmpeg',
    name: 'FFmpeg',
    purpose: '视频成片导出（需 libx264 与字幕滤镜）',
    website: 'https://ffmpeg.org/download.html',
    installCommand: 'brew install ffmpeg-full',
    pathConfigurable: false,
    oneClickInstall: { version: '9.1', sizeBytes: 28_623_086 },
  },
  freecad: {
    id: 'freecad',
    name: 'FreeCAD',
    purpose: 'CAD 修改与产品造型核验',
    website: 'https://www.freecad.org/downloads.php',
    installCommand: 'brew install --cask freecad',
    pathConfigurable: true,
    oneClickInstall: { version: '26.3', sizeBytes: 605_994_537 },
  },
  blender: {
    id: 'blender',
    name: 'Blender',
    purpose: '产品造型',
    website: 'https://www.blender.org/download/',
    installCommand: 'brew install --cask blender',
    pathConfigurable: false,
    oneClickInstall: { version: '5.3.0', sizeBytes: 359_893_873 },
  },
  freerouting: {
    id: 'freerouting',
    name: 'FreeRouting',
    purpose: 'KiCad 电路板自动布线（本机）',
    website: 'https://github.com/freerouting/freerouting/releases/tag/v2.6.0',
    pathConfigurable: false,
    oneClickInstall: { version: '2.6.0', sizeBytes: 22967212 },
  },
  'bambu-studio': {
    id: 'bambu-studio',
    name: 'Bambu Studio',
    purpose: '在 macOS 上打开结构设计已锁定的 STEP 版本',
    website: 'https://bambulab.com/zh/download/studio',
    pathConfigurable: false,
  },
  kicad: {
    id: 'kicad',
    name: 'KiCad',
    purpose: '电路板与原理图：查看、检查、导出 Gerber/BOM',
    website: 'https://www.kicad.org/download/macos/',
    installCommand: 'brew install --cask kicad',
    pathConfigurable: false,
    oneClickInstall: { version: '10.0.8', sizeBytes: 1_405_602_755 },
  },
  adb: {
    id: 'adb',
    name: 'adb（Android platform-tools）',
    purpose: 'Android 真机连接',
    website: 'https://developer.android.com/tools/releases/platform-tools',
    installCommand: 'brew install --cask android-platform-tools',
    pathConfigurable: false,
    oneClickInstall: { version: '37.0.3', sizeBytes: 16_597_626 },
  },
}

export type ExternalToolState = 'ready' | 'missing' | 'unusable' | 'checking'

export type ExternalToolInstallPhase =
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'uninstalling'
  | 'failed'
  | 'cancelled'

export interface ExternalToolInstall {
  phase: ExternalToolInstallPhase
  /** 0-100 while downloading; null otherwise. */
  percent: number | null
  receivedBytes: number
  totalBytes: number | null
  message: string | null
}

export const EXTERNAL_TOOL_INSTALL_ACTIVE: readonly ExternalToolInstallPhase[] = [
  'downloading',
  'verifying',
  'installing',
  'uninstalling',
]

export interface ExternalToolStatus {
  id: ExternalToolId
  state: ExternalToolState
  /** Executable found, with the home directory shown as `~`. */
  path: string | null
  version: string | null
  /** Why it is missing or unusable, or a note about a ready tool (e.g. not logged in). */
  detail: string | null
  checkedAt: number | null
  /** Fixed command selected by the probe for this workspace. Never executed by Studio. */
  installCommand?: string
  /** Explicit policy for tools with managed updates or a blocked installation. */
  installAction?: 'install' | 'repair' | 'update' | 'blocked'
  /** The running or last one-click install / uninstall, if any. */
  install?: ExternalToolInstall | null
  /** Where Studio installed its own copy (shown as `~/...`); only that copy can be uninstalled. */
  installedByStudio?: string | null
}

export function isExternalToolId(value: unknown): value is ExternalToolId {
  return typeof value === 'string' && (EXTERNAL_TOOL_IDS as readonly string[]).includes(value)
}
