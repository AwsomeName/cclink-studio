import type { CodexHostOriginKind } from '@shared/compute-slots'
import type {
  CodexHostPrepareOpenErrorCode,
  CodexHostPrepareOpenResult,
  CodexHostProjectList,
  CodexHostWorkspaceError,
} from '@shared/codexhost-workspace'

export type ProbeErrorCategory =
  | 'offline'
  | 'timeout'
  | 'not-ready'
  | 'auth'
  | 'local-token-rejected'
  | 'rate-limited'
  | 'incompatible'

export type MachineProbeState =
  | { kind: 'probing' }
  | { kind: 'online'; data: CodexHostProjectList }
  | {
      kind: 'error'
      category: ProbeErrorCategory
      code: string
      networkCode?: string
      retryAfterUntil?: number
      recovery?: string
    }

export interface PendingOpenState {
  attemptId: number
  generation: number
  name: string
  path: string
  showOverlay: boolean
  slow: boolean
}

export interface InlineOpenError {
  code: CodexHostPrepareOpenErrorCode | 'OPEN_FAILED'
  title: string
  body: string
  detail: string
  parentDir?: string
  parentName?: string
  retryPath?: string
  retryName?: string
}

export interface ProbeErrorPresentation {
  isAuthError: boolean
  rateWaitSec: number
  pillLabel: string
  pillTone: 'online' | 'warn' | 'offline' | 'bad'
  cardReason: string
  recoveryTitle: string
  recoveryDescription: string
  detail: string
}

export function cleanMachineDisplayName(name: string): string {
  const trimmed = name.trim()
  const cleaned = trimmed.replace(/\.local$/iu, '')
  return cleaned || trimmed
}

export function expandHomePath(input: string, homeDir?: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  const normalizedHome = homeDir?.trim().replace(/(.)\/+$/u, '$1')
  if (normalizedHome) {
    if (trimmed === '~') return normalizedHome
    if (trimmed.startsWith('~/')) {
      const base = normalizedHome === '/' ? '' : normalizedHome
      return `${base}/${trimmed.slice(2)}`.replace(/(.)\/+$/u, '$1')
    }
  }
  return trimmed.replace(/(.)\/+$/u, '$1')
}

export function shortenHomePath(path: string, homeDir?: string): string {
  if (!homeDir) return path
  const home = homeDir.trim().replace(/(.)\/+$/u, '$1')
  if (!home || home === '/') return path
  if (path === home) return '~'
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
  return path
}

export function parentPathOf(path: string): string {
  const normalized = path.replace(/(.)\/+$/u, '$1')
  const index = normalized.lastIndexOf('/')
  return index <= 0 ? '/' : normalized.slice(0, index)
}

export function basenameOf(path: string): string {
  return path.split('/').filter(Boolean).at(-1) || path
}

export function formatOriginLabel(
  originKind: CodexHostOriginKind,
  style: 'card' | 'header',
): string {
  switch (originKind) {
    case 'loopback':
      return '本机'
    case 'lan':
      return style === 'card' ? '另一台电脑（同一局域网）' : '另一台电脑 · 同一局域网'
    case 'tailscale':
      return style === 'card' ? '另一台电脑（Tailscale）' : '另一台电脑 · Tailscale'
    case 'relay-v2':
      return '另一台电脑 · Relay v2'
    case 'https':
      return style === 'card' ? '另一台电脑（加密连接）' : '另一台电脑 · 加密连接'
  }
}

export function classifyProbeFailure(error: CodexHostWorkspaceError): ProbeErrorCategory {
  const code = error.code.toLowerCase()
  const msg = error.message.toLowerCase()
  if (
    code === 'local-token-rejected' ||
    code === 'local_token_rejected' ||
    /本机令牌|local token/iu.test(msg)
  ) {
    return 'local-token-rejected'
  }
  if (
    code === 'auth' ||
    code === 'auth_failed' ||
    code === 'auth-failed' ||
    /令牌无效|重新生成|登录.*失效|401|403|unauthorized/iu.test(msg)
  ) {
    return 'auth'
  }
  if (
    code === 'incompatible' ||
    code === 'protocol_incompatible' ||
    /版本不支持|版本过旧|不支持客户端通道|升级.*codexhost/iu.test(msg)
  ) {
    return 'incompatible'
  }
  if (code === 'rate-limited' || code === 'rate_limited' || /限流|次数过多|429/iu.test(msg)) {
    return 'rate-limited'
  }
  if (code === 'not-ready' || code === 'not_ready' || /正在启动|503/iu.test(msg)) {
    return 'not-ready'
  }
  if (code === 'timeout' || code === 'request_timeout' || /超时|timeout/iu.test(msg)) {
    return 'timeout'
  }
  return 'offline'
}

export function describeProbeError(
  probe: Extract<MachineProbeState, { kind: 'error' }>,
  cleanMachineName: string,
  originKind: CodexHostOriginKind,
  nowSec: number,
): ProbeErrorPresentation {
  const isAuthError = probe.category === 'auth' || probe.category === 'local-token-rejected'
  const rateWaitSec =
    probe.category === 'rate-limited' && probe.retryAfterUntil
      ? Math.max(0, probe.retryAfterUntil - nowSec)
      : 0

  if (probe.recovery)
    return {
      isAuthError: probe.code === 'identity-mismatch',
      rateWaitSec,
      pillLabel:
        probe.code === 'identity-mismatch' ? '身份不符' : rateWaitSec ? '主机限流' : '连接中断',
      pillTone: probe.code === 'identity-mismatch' ? 'bad' : 'warn',
      cardReason: probe.recovery,
      recoveryTitle: cleanMachineName + ' 暂不可用',
      recoveryDescription: probe.recovery,
      detail: probe.code,
    }
  switch (probe.category) {
    case 'auth':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '▲ 登录已失效',
        pillTone: 'bad',
        cardReason: '这台电脑的登录链接已过期或被重置，更新后即可继续使用',
        recoveryTitle: `“${cleanMachineName}”的登录链接已失效`,
        recoveryDescription:
          '对方电脑可能重新生成了登录凭据，前往设置粘贴最新登录链接即可恢复连接。',
        detail: '错误类型：auth (HTTP 401/403)',
      }
    case 'local-token-rejected':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '▲ 登录已失效',
        pillTone: 'bad',
        cardReason: '当前保存的是本机专用凭据，无法跨电脑使用，请更新连接',
        recoveryTitle: '连接凭据不支持跨电脑使用',
        recoveryDescription:
          '当前保存的是本机专用凭据。请到那台电脑的 CodexHost「设置 → 连接设备」复制远程登录链接后更新。',
        detail: '错误类型：local-token-rejected',
      }
    case 'incompatible':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '✕ 版本不支持',
        pillTone: 'bad',
        cardReason: '这台电脑上的 CodexHost 版本过旧，请先在那边升级到最新版',
        recoveryTitle: '那台电脑上的 CodexHost 版本不支持',
        recoveryDescription: `请先在“${cleanMachineName}”上将 CodexHost 升级到最新版本后再试。`,
        detail: '错误类型：incompatible',
      }
    case 'rate-limited':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '▲ 暂时限流',
        pillTone: 'warn',
        cardReason: '对方电脑暂时限制了连接请求，请稍后再试',
        recoveryTitle: '验证太频繁，请稍后再试',
        recoveryDescription: '对方电脑暂时限制了连接请求，请稍后再试。',
        detail: '错误类型：rate-limited (HTTP 429)',
      }
    case 'not-ready':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '⟳ 尚未就绪',
        pillTone: 'warn',
        cardReason: '这台电脑上的 CodexHost 尚未就绪，请稍等几秒后重试',
        recoveryTitle: `“${cleanMachineName}”上的 CodexHost 尚未就绪`,
        recoveryDescription: '请稍后重试。若持续失败，请检查 CodexHost Web 与 Host 的连接。',
        detail: '错误类型：not-ready',
      }
    case 'timeout':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '○ 离线',
        pillTone: 'offline',
        cardReason: '连接这台电脑超时，请确认网络稳定后重试',
        recoveryTitle: `连接“${cleanMachineName}”超时`,
        recoveryDescription: '对方电脑响应过慢或网络不稳定，请稍后再试。',
        detail: '错误类型：timeout',
      }
    case 'offline':
      return {
        isAuthError,
        rateWaitSec,
        pillLabel: '○ 离线',
        pillTone: 'offline',
        cardReason: '连不上这台电脑，请确认它已开机并打开了 CodexHost',
        recoveryTitle: `连不上“${cleanMachineName}”`,
        recoveryDescription: `请确认那台电脑已开机、正在运行 CodexHost，且与当前电脑网络互通。${
          originKind === 'lan'
            ? '也请检查「系统设置 → 隐私与安全性 → 本地网络」中是否允许了 CCLink Studio。'
            : ''
        }`,
        detail: `错误类型：unreachable${probe.networkCode ? ` · 网络码：${probe.networkCode}` : ''}`,
      }
  }
}

export function describeProbePill(probe: MachineProbeState): {
  label: string
  tone: 'online' | 'warn' | 'offline' | 'bad'
} {
  if (probe.kind === 'probing') return { label: '⟳ 正在连接…', tone: 'warn' }
  if (probe.kind === 'online') {
    return {
      label: probe.data.filesAvailable ? '● 在线' : '● 在线 · 仅会话',
      tone: 'online',
    }
  }
  const info = describeProbeError(probe, '', 'lan', 0)
  return { label: info.pillLabel, tone: info.pillTone }
}

export function buildInlineOpenError(
  result: Extract<CodexHostPrepareOpenResult, { ok: false }>,
  requestedPath: string,
  cleanMachineName: string,
  explicitName?: string,
): InlineOpenError {
  switch (result.code) {
    case 'WORKSPACE_NOT_FOUND':
      return {
        code: result.code,
        title: '找不到这个文件夹',
        body: `“${cleanMachineName}”上不存在 ${requestedPath}。请检查拼写，或浏览上一级目录重新选择。`,
        detail: '错误码：WORKSPACE_NOT_FOUND',
      }
    case 'NOT_A_DIRECTORY': {
      const parentDir = result.parentDir || parentPathOf(requestedPath)
      return {
        code: result.code,
        title: '这是一个文件，不是文件夹',
        body: '请选择该文件所在的上一级文件夹作为工作空间打开。',
        detail: '错误码：NOT_A_DIRECTORY',
        parentDir,
        parentName: basenameOf(parentDir),
      }
    }
    case 'INVALID_PATH':
      return {
        code: result.code,
        title: '请输入完整的文件夹路径',
        body: result.message,
        detail: '校验规则：POSIX 绝对路径',
      }
    case 'FILES_SERVICE_UNAVAILABLE':
      return {
        code: result.code,
        title: '这台电脑暂未开启文件预览服务',
        body: '对方电脑未开启文件预览服务，无法确认文件夹内容。',
        detail: '错误码：FILES_SERVICE_UNAVAILABLE',
      }
    case 'AUTH_FAILED':
      return {
        code: result.code,
        title: `“${cleanMachineName}”的登录链接已失效`,
        body: '那台电脑可能重新生成了登录凭据，前往设置更新登录链接后即可继续使用。',
        detail: '错误类型：auth (HTTP 401/403)',
      }
    case 'LOCAL_TOKEN_REJECTED':
      return {
        code: result.code,
        title: '连接凭据不支持跨电脑使用',
        body: '当前保存的是本机专用凭据。请到那台电脑的 CodexHost「设置 → 连接设备」复制远程登录链接后更新。',
        detail: '错误类型：local-token-rejected',
      }
    case 'INCOMPATIBLE':
      return {
        code: result.code,
        title: '那台电脑上的 CodexHost 版本不支持',
        body: `请先在“${cleanMachineName}”上将 CodexHost 升级到最新版本后再试。`,
        detail: '错误类型：incompatible',
        retryPath: requestedPath,
        retryName: explicitName,
      }
    case 'RATE_LIMITED':
      return {
        code: result.code,
        title: '验证太频繁，请稍后再试',
        body: result.message,
        detail: '错误类型：rate-limited (HTTP 429)',
        retryPath: requestedPath,
        retryName: explicitName,
      }
    case 'NOT_READY':
      return {
        code: result.code,
        title: `“${cleanMachineName}”上的 CodexHost 尚未就绪`,
        body: '请稍后重试。若持续失败，请检查 CodexHost Web 与 Host 的连接。',
        detail: '错误类型：not-ready',
        retryPath: requestedPath,
        retryName: explicitName,
      }
    case 'TIMEOUT':
      return {
        code: result.code,
        title: `连接“${cleanMachineName}”超时`,
        body: '对方电脑响应过慢或网络不稳定，请稍后再试。',
        detail: '错误类型：timeout',
        retryPath: requestedPath,
        retryName: explicitName,
      }
    case 'UNREACHABLE':
      return {
        code: result.code,
        title: `连不上“${cleanMachineName}”`,
        body: '请确认那台电脑已开机、正在运行 CodexHost，且与当前电脑网络互通。',
        detail: `错误类型：unreachable${result.networkCode ? ` · 网络码：${result.networkCode}` : ''}`,
        retryPath: requestedPath,
        retryName: explicitName,
      }
    case 'ACCESS_DENIED':
    case 'UNVERIFIED_PATH':
      return {
        code: result.code,
        title: result.code === 'ACCESS_DENIED' ? '无权访问这个文件夹' : '无法核验文件夹位置',
        body: result.message,
        detail: result.code,
        retryPath: requestedPath,
        retryName: explicitName,
      }
    case 'NOT_CONFIGURED':
    case 'REMOTE_ERROR':
      return {
        code: result.code,
        title: '无法打开这个文件夹',
        body: result.message,
        detail: `错误码：${result.code}`,
        retryPath: requestedPath,
        retryName: explicitName,
      }
  }
}
