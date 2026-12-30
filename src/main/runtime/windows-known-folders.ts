import type { App } from 'electron'

const FOLDERS = ['desktop', 'documents', 'downloads'] as const

/**
 * Windows 的桌面、文稿、下载目录可能被删除，或重定向到已断开的磁盘，此时 app.getPath 会抛错。
 * 缺失时退回用户主目录，避免整个工作台无法启动。主目录本就在允许访问范围内，不扩大权限。
 */
export function ensureWindowsKnownFolders(
  app: Pick<App, 'getPath' | 'setPath'>,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') return
  for (const name of FOLDERS) {
    try {
      app.getPath(name)
    } catch {
      console.warn(`[CCLink Studio] Windows 目录 ${name} 不可用，改用用户主目录`)
      app.setPath(name, app.getPath('home'))
    }
  }
}
