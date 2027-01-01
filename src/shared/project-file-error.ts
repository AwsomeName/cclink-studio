export const errorMessages = {
  'read-only': '远程项目暂不支持写入',
  invalid: '参数无效',
  denied: '访问被拒绝',
  'not-found': '文件不存在',
  conflict: '文件已变化，请重新读取',
  'too-large': '超过大小限制',
  'rate-limited': '调用过于频繁',
  stale: '视图已失效',
  unavailable: '服务暂不可用',
}
export type ProjectFileCode = keyof typeof errorMessages
export class ProjectFileError extends Error {
  constructor(
    readonly code: ProjectFileCode,
    message: string = errorMessages[code],
  ) {
    super(message)
  }
}
