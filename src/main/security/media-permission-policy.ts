import type { App, Session, WebContents } from 'electron'

/**
 * 麦克风/摄像头权限策略（语音输入 D4）。
 *
 * - 只有 Studio 主工作台、仅音频（语音输入）或持有一次性桌面授权的空类型请求可放行；
 * - 内嵌浏览器、辅助窗口、其他任何 webContents 的 `media` 请求一律拒绝；
 * - 其他权限（通知、剪贴板等）保持 Electron 原有的默认放行，不在这里改变行为。
 *
 * 必须按 webContents 判断而不是按 session：内嵌网页可能与主窗口共用 defaultSession。
 */
export interface MediaPermissionPolicyOptions {
  allowDisplayCapture?(contentsId: number): boolean
  mainWebContentsId(): number | null
}

interface MediaRequestDetails {
  mediaTypes?: Array<'video' | 'audio'>
}

export function decideMediaRequest(
  contentsId: number | null,
  mainId: number | null,
  details: MediaRequestDetails,
  allowDisplayCapture?: MediaPermissionPolicyOptions['allowDisplayCapture'],
): boolean {
  if (contentsId === null || mainId === null || contentsId !== mainId) return false
  const types = details.mediaTypes
  if (!Array.isArray(types)) return false
  if (types.length === 0) return allowDisplayCapture?.(contentsId) === true
  return types.every((type) => type === 'audio')
}

export function decideMediaCheck(
  contentsId: number | null,
  mainId: number | null,
  mediaType: string | undefined,
): boolean {
  if (contentsId === null || mainId === null || contentsId !== mainId) return false
  return mediaType === 'audio'
}

export function applyMediaPermissionPolicy(
  session: Session,
  options: MediaPermissionPolicyOptions,
): void {
  session.setPermissionRequestHandler(
    (contents: WebContents | null, permission, callback, details) => {
      if (permission !== 'media') {
        callback(true)
        return
      }
      const allowed = decideMediaRequest(
        contents?.id ?? null,
        options.mainWebContentsId(),
        details as MediaRequestDetails,
        options.allowDisplayCapture,
      )
      if (!allowed)
        console.log('[MediaPermission]', {
          event: 'denied',
          main: contents?.id === options.mainWebContentsId(),
          mediaTypes: (details as MediaRequestDetails).mediaTypes ?? [],
        })
      callback(allowed)
    },
  )
  session.setPermissionCheckHandler((contents, permission, _origin, details) => {
    if (permission !== 'media') return true
    return decideMediaCheck(
      contents?.id ?? null,
      options.mainWebContentsId(),
      (details as { mediaType?: string }).mediaType,
    )
  })
}

/** 必须在 app ready 之前调用，才能覆盖 defaultSession 与之后创建的每个 partition。 */
export function installMediaPermissionPolicy(
  app: App,
  options: MediaPermissionPolicyOptions,
): void {
  app.on('session-created', (created) => {
    applyMediaPermissionPolicy(created, options)
    // 同 network-proxy：Electron 43 的 Session 初始化可能覆盖同步设置，推迟一拍再设一次（幂等）。
    setImmediate(() => applyMediaPermissionPolicy(created, options))
  })
}
