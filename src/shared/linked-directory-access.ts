/**
 * 链接目录（指向工作区外的目录软链接）访问授权缺失或失效时，主进程抛出的错误。
 * 错误消息末尾携带工作区内的链接路径，renderer 据此发起主进程拥有的授权确认；
 * 授权本身仍由 FileService.authorizeLinkedDirectory 校验并弹窗，renderer 无法伪造。
 */
const LINK_AUTH_REQUIRED_MARKER = 'LINK_AUTH_REQUIRED: 链接目录需要重新授权: '

/** 保留 OUTSIDE_WORKSPACE 前缀：仍属越界拒绝，只是额外指明可通过授权解除的链接。 */
export function linkAuthRequiredMessage(linkPath: string): string {
  return `OUTSIDE_WORKSPACE: ${LINK_AUTH_REQUIRED_MARKER}${linkPath}`
}

/** 从（可能被 Electron IPC 包装过的）错误中取出需要授权的链接路径。 */
export function parseLinkAuthRequired(error: unknown): string | null {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error)
  const index = message.lastIndexOf(LINK_AUTH_REQUIRED_MARKER)
  if (index === -1) return null
  const linkPath = message.slice(index + LINK_AUTH_REQUIRED_MARKER.length).trim()
  return linkPath.startsWith('/') ? linkPath : null
}
