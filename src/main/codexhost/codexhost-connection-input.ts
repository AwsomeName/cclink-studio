import type {
  CodexHostConnectionInput,
  CodexHostInputIssue,
  CodexHostOriginKind,
} from '../../shared/compute-slots'
import { CodexHostOriginError, parseCodexHostOrigin } from './codexhost-origin'

/**
 * Turns what the user pasted into an address and a remote access token, offline.
 *
 * CodexHost's own way to hand out a machine is one link, `<origin>#token=<remote token>` (the
 * QR code and “复制登录链接” in 设置 → 连接设备), or `codexhost web pair --json` printing
 * `{url, token}`. The local link `127.0.0.1/?token=` carries a token CodexHost only accepts on
 * this computer's loopback port, so it is recognised and refused here instead of failing with 401.
 *
 * Runs in the main process only. Results never include the token except in {@link ParsedCodexHost},
 * which must stay in the main process.
 */
export interface ParsedCodexHost {
  ok: true
  origin: string
  originKind: CodexHostOriginKind
  token: string
  fromPairJson: boolean
}

export interface CodexHostInputProblem {
  ok: false
  issue: CodexHostInputIssue
  message: string
  host: string | null
  prefillOrigin: string | null
}

export type CodexHostInputResult = ParsedCodexHost | CodexHostInputProblem

const MAX_INPUT_CHARS = 8192
const MIN_TOKEN = 16
const MAX_TOKEN = 512

export function parseCodexHostConnection(input: CodexHostConnectionInput): CodexHostInputResult {
  if (input.kind === 'manual') return parseManual(input.origin, input.token)
  return parsePasted(input.text)
}

export function maskCodexHostToken(token: string): string {
  return `••••${token.slice(-4)}`
}

function parsePasted(raw: string): CodexHostInputResult {
  const text = raw.slice(0, MAX_INPUT_CHARS).trim()
  if (!text) return problem('empty', '粘贴另一台电脑 CodexHost 里复制的登录链接')
  if (text.startsWith('{')) return parsePairJson(text)
  if (/^chc_/i.test(text) || /:4398(\/|$|\b)/.test(text)) {
    return problem(
      'client-token',
      '这是 CodexHost 外部客户端（4398 端口）的令牌，读不到账号和额度。请在那台电脑的“设置 → 连接设备”复制登录链接',
    )
  }
  const joined = joinWrappedLink(text)
  if (!/^https?:\/\//i.test(joined)) {
    if (/^\S{16,}$/.test(joined)) {
      return problem(
        'bare-token',
        '只有令牌没有地址。请粘贴整条登录链接，或展开“分别填写地址和令牌”',
      )
    }
    return problem(
      'not-a-link',
      '没认出 CodexHost 登录链接。链接形如 http://192.168.1.20:4400/#token=… 或 https://名称.r.chost.dev/#token=…',
    )
  }
  return parseLink(joined, false)
}

/** A link wrapped by a narrow terminal: lines without spaces that together form one URL. */
function joinWrappedLink(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim())
  if (lines.length > 1 && lines.every((line) => line && !/\s/.test(line))) return lines.join('')
  return text
}

function parsePairJson(text: string): CodexHostInputResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return problem('not-a-link', '这段 JSON 不完整，请复制 codexhost web pair --json 的整行输出')
  }
  const object =
    value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const url = typeof object['url'] === 'string' ? object['url'].trim() : ''
  const token = typeof object['token'] === 'string' ? object['token'].trim() : ''
  if (!url || !token) {
    return problem('not-a-link', '这段 JSON 缺少 url 或 token，请复制 web pair --json 的整行输出')
  }
  const linked = parseLink(url, true, token)
  if (!linked.ok) return linked
  if (linked.token !== token) {
    return problem(
      'pair-json-mismatch',
      'JSON 里链接带的令牌和 token 字段不一致，请重新复制整行输出',
    )
  }
  return linked
}

function parseLink(
  link: string,
  fromPairJson: boolean,
  fallbackToken?: string,
): CodexHostInputResult {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return problem('not-a-link', '链接格式不对，请在 CodexHost 里点“复制登录链接”后整条粘贴')
  }
  const host = url.host || null
  const hashToken = new URLSearchParams(url.hash.replace(/^#/, '')).get('token')
  const queryToken = url.searchParams.get('token')
  const loopback = isLoopback(url.hostname)
  if (queryToken !== null || loopback) {
    return problem(
      'local-link',
      '这是本机登录链接，只能在 CodexHost 所在的电脑上用，连另一台电脑会被拒绝（401）',
      host,
    )
  }
  if (url.username || url.password) {
    return problem('invalid-address', '链接里不能带用户名或密码', host)
  }
  if (url.pathname && url.pathname !== '/') {
    return problem(
      'invalid-address',
      '暂不支持带路径的地址，请使用 CodexHost 根地址的登录链接',
      host,
    )
  }
  const origin = `${url.protocol}//${url.host}`
  const token = (hashToken ?? fallbackToken ?? '').trim()
  if (!token) {
    return problem(
      'missing-token',
      '只有地址，缺少访问令牌。请在那台电脑点“复制登录链接”整条复制，不要只复制浏览器地址栏',
      host,
      safeOrigin(origin),
    )
  }
  const tokenProblem = checkToken(token)
  if (tokenProblem) return { ...tokenProblem, host }
  return withOrigin(origin, token, fromPairJson, host)
}

function parseManual(rawOrigin: string, rawToken: string): CodexHostInputResult {
  const originText = rawOrigin.trim()
  if (!originText) return problem('invalid-address', '请填写地址')
  let url: URL
  try {
    url = new URL(originText)
  } catch {
    return problem('invalid-address', '地址格式无效，请填写 http:// 或 https:// 开头的地址')
  }
  if (isLoopback(url.hostname)) {
    return problem(
      'local-link',
      '这是本机地址。添加这台电脑请用“一键接入本机 CodexHost”；手动填写只用于另一台电脑',
      url.host,
    )
  }
  const token = rawToken.trim()
  const tokenProblem = checkToken(token)
  if (tokenProblem) return { ...tokenProblem, host: url.host }
  return withOrigin(originText, token, false, url.host)
}

function withOrigin(
  originText: string,
  token: string,
  fromPairJson: boolean,
  host: string | null,
): CodexHostInputResult {
  try {
    const { origin, kind } = parseCodexHostOrigin(originText)
    return { ok: true, origin, originKind: kind, token, fromPairJson }
  } catch (error) {
    const message = error instanceof CodexHostOriginError ? error.message : '地址格式无效'
    const issue: CodexHostInputIssue = /https/.test(message) ? 'public-http' : 'invalid-address'
    return problem(issue, message, host)
  }
}

function checkToken(token: string): CodexHostInputProblem | null {
  if (!token) return problem('token-incomplete', '请填写访问令牌')
  if (/[•…]|\.\.\./.test(token)) {
    return problem(
      'token-incomplete',
      '令牌是打码后的文字，请在 CodexHost 里点“复制登录链接”重新复制',
    )
  }
  if (/\s/.test(token) || token.length < MIN_TOKEN || token.length > MAX_TOKEN) {
    return problem(
      'token-incomplete',
      `令牌不完整（现在只有 ${token.length} 位），可能复制时被截断了。请在 CodexHost 里点“复制登录链接”`,
    )
  }
  return null
}

function safeOrigin(origin: string): string | null {
  try {
    return parseCodexHostOrigin(origin).origin
  } catch {
    return null
  }
}

function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  )
}

function problem(
  issue: CodexHostInputIssue,
  message: string,
  host: string | null = null,
  prefillOrigin: string | null = null,
): CodexHostInputProblem {
  return { ok: false, issue, message, host, prefillOrigin }
}
