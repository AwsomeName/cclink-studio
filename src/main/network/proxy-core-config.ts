/**
 * ADR 0031：Studio 生成的 mihomo 配置。纯函数，便于审计“只监听回环、无 TUN、无对外监听”。
 * YAML 是 JSON 的超集，直接输出 JSON，避免引入第二套序列化。
 */

export const PROXY_CORE_SELECT_GROUP = '节点选择'
export const PROXY_CORE_AUTO_GROUP = '自动选择'
export const PROXY_CORE_PROVIDER = 'subscription'
const HEALTH_CHECK_URL = 'https://www.gstatic.com/generate_204'

export interface ProxyCoreConfigInput {
  mixedPort: number
  controllerPort: number
  secret: string
  subscriptionUrl: string
}

export function buildProxyCoreConfig(input: ProxyCoreConfigInput): Record<string, unknown> {
  return {
    'mixed-port': input.mixedPort,
    'bind-address': '127.0.0.1',
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'warning',
    ipv6: false,
    'external-controller': `127.0.0.1:${input.controllerPort}`,
    secret: input.secret,
    'geo-auto-update': false,
    profile: { 'store-selected': true, 'store-fake-ip': false },
    tun: { enable: false },
    'proxy-providers': {
      [PROXY_CORE_PROVIDER]: {
        type: 'http',
        url: input.subscriptionUrl,
        path: './providers/subscription.yaml',
        interval: 3600,
        'health-check': { enable: true, url: HEALTH_CHECK_URL, interval: 600 },
      },
    },
    'proxy-groups': [
      {
        name: PROXY_CORE_SELECT_GROUP,
        type: 'select',
        proxies: [PROXY_CORE_AUTO_GROUP],
        use: [PROXY_CORE_PROVIDER],
      },
      {
        name: PROXY_CORE_AUTO_GROUP,
        type: 'url-test',
        use: [PROXY_CORE_PROVIDER],
        url: HEALTH_CHECK_URL,
        interval: 300,
      },
    ],
    // 不使用 GEOIP/GEOSITE：内核不会自行下载地理数据库。
    rules: [
      'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
      'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
      'IP-CIDR,169.254.0.0/16,DIRECT,no-resolve',
      'DOMAIN-SUFFIX,local,DIRECT',
      'DOMAIN-SUFFIX,cn,DIRECT',
      `MATCH,${PROXY_CORE_SELECT_GROUP}`,
    ],
  }
}

export type SubscriptionUrlParseResult =
  | { ok: true; url: string; host: string }
  | { ok: false; error: string }

export function parseSubscriptionUrl(raw: string): SubscriptionUrlParseResult {
  const value = raw.trim()
  if (!value) return { ok: false, error: '请粘贴订阅链接' }
  if (value.length > 4096) return { ok: false, error: '订阅链接过长' }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { ok: false, error: '订阅链接格式无效' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: '订阅链接必须以 https:// 或 http:// 开头' }
  }
  return { ok: true, url: url.toString(), host: url.host }
}

/** 日志/诊断里出现订阅链接时只保留主机名，令牌一律去掉。 */
export function redactSubscription(text: string, subscriptionUrl: string | null): string {
  let output = text
  if (subscriptionUrl) {
    const host = safeHost(subscriptionUrl)
    output = output.split(subscriptionUrl).join(host ? `<订阅:${host}>` : '<订阅>')
  }
  return output.replace(/https?:\/\/[^\s"'<>]+/g, (match) => {
    const host = safeHost(match)
    return host ? `${match.startsWith('https') ? 'https' : 'http'}://${host}/…` : '<url>'
  })
}

function safeHost(value: string): string | null {
  try {
    return new URL(value).host
  } catch {
    return null
  }
}
