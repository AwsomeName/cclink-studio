import type { App } from 'electron'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { appDisplayName, APP_USER_DATA_DIR_NAME, DEV_USER_DATA_DIR_NAME } from './app-metadata'

export interface UserDataPathDiagnostics {
  fixedUserDataPath: string
}

let lastUserDataPathDiagnostics: UserDataPathDiagnostics | null = null

export function getUserDataPathDiagnostics(): UserDataPathDiagnostics | null {
  return lastUserDataPathDiagnostics
}

/**
 * Packaged smoke tests need an isolated profile so they never touch a developer's real state.
 * Production launches ignore the override unless the explicit smoke guard is also present.
 */
export function resolveMainUserDataOverride(
  isPackaged: boolean,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const candidate = environment['CCLINK_STUDIO_TEST_USER_DATA_PATH']
  if (!candidate) return undefined
  if (!isPackaged || environment['CCLINK_STUDIO_PACKAGED_SMOKE'] === '1') return candidate
  return undefined
}

/**
 * 安装版沿用原目录，源码开发版单独存储。必须在申请单实例锁和初始化服务前设置。
 */
export function configureFixedUserDataPath(app: App, testUserDataPath?: string): string {
  const isDev = !app.isPackaged
  const fixedUserDataPath =
    testUserDataPath && isAbsolute(testUserDataPath)
      ? testUserDataPath
      : join(app.getPath('appData'), isDev ? DEV_USER_DATA_DIR_NAME : APP_USER_DATA_DIR_NAME)
  mkdirSync(fixedUserDataPath, { recursive: true })
  lastUserDataPathDiagnostics = { fixedUserDataPath }

  app.setName(appDisplayName(isDev))
  app.setPath('userData', fixedUserDataPath)
  return fixedUserDataPath
}
