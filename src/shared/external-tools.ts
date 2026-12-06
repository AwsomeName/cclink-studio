/**
 * Third-party programs Studio uses but does not ship: one fixed catalog, detected by the main
 * process and shown by the same card in settings and wherever a feature needs the tool.
 */

export const EXTERNAL_TOOL_IDS = [
  'codex',
  'agy',
  'git',
  'ffmpeg',
  'freecad',
  'blender',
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
  /** Studio keeps a user-chosen executable for this tool (only FreeCAD has an owner for it). */
  pathConfigurable: boolean
  /**
   * Studio can download the official, pinned build and copy it into `~/Applications` (no admin
   * password). The URL and checksum stay in the main process catalog.
   */
  oneClickInstall?: { version: string; sizeBytes: number }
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
  },
  ffmpeg: {
    id: 'ffmpeg',
    name: 'FFmpeg',
    purpose: '视频成片导出（需 libx264 与字幕滤镜）',
    website: 'https://ffmpeg.org/download.html',
    installCommand: 'brew install ffmpeg-full',
    pathConfigurable: false,
  },
  freecad: {
    id: 'freecad',
    name: 'FreeCAD',
    purpose: 'CAD 修改与产品造型核验',
    website: 'https://www.freecad.org/downloads.php',
    installCommand: 'brew install --cask freecad',
    pathConfigurable: true,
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
  adb: {
    id: 'adb',
    name: 'adb（Android platform-tools）',
    purpose: 'Android 真机连接',
    website: 'https://developer.android.com/tools/releases/platform-tools',
    installCommand: 'brew install --cask android-platform-tools',
    pathConfigurable: false,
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
  /** The running or last one-click install / uninstall, if any. */
  install?: ExternalToolInstall | null
  /** Where Studio installed its own copy (shown as `~/...`); only that copy can be uninstalled. */
  installedByStudio?: string | null
}

export function isExternalToolId(value: unknown): value is ExternalToolId {
  return typeof value === 'string' && (EXTERNAL_TOOL_IDS as readonly string[]).includes(value)
}
