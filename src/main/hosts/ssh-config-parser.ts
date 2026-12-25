/**
 * Read-only view of ~/.ssh/config. Studio never writes this file and never opens the identity
 * files it names; ssh itself remains the only consumer of keys.
 */
export interface SshConfigHost {
  alias: string
  address: string
  port: number
  user?: string
  /** The target is only reachable through a jump host or proxy, so a direct TCP probe is useless. */
  proxied: boolean
}

export interface SshConfig {
  hosts: SshConfigHost[]
  warnings: string[]
  /** Applies every matching block, including wildcards, like ssh does. */
  resolve(alias: string): Omit<SshConfigHost, 'alias'>
}

interface Block {
  patterns: string[]
  values: Map<string, string>
}

const SUPPORTED = new Set(['hostname', 'user', 'port', 'proxyjump', 'proxycommand'])

/** ssh_config words: whitespace separated, optionally double quoted, `#` starts a comment. */
function words(text: string): string[] {
  const result: string[] = []
  for (const match of text.matchAll(/"([^"]*)"|([^\s"]+)/g)) {
    if (match[1] === undefined && match[2].startsWith('#')) break
    result.push(match[1] ?? match[2])
  }
  return result
}

function matches(pattern: string, alias: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*+/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${source}$`, 'i').test(alias)
}

function applies(patterns: string[], alias: string): boolean {
  if (patterns.some((p) => p.startsWith('!') && matches(p.slice(1), alias))) return false
  return patterns.some((p) => !p.startsWith('!') && matches(p, alias))
}

export function parseSshConfig(text: string): SshConfig {
  const blocks: Block[] = []
  const warnings: string[] = []
  // Directives before the first Host line apply to every host.
  let block: Block | null = { patterns: ['*'], values: new Map() }
  blocks.push(block)
  for (const [index, raw] of text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.+)$/.exec(line)
    if (!match) {
      warnings.push(`第 ${index + 1} 行无法识别，已跳过`)
      continue
    }
    const key = match[1].toLowerCase()
    const values = words(match[2])
    if (!values.length) {
      warnings.push(`第 ${index + 1} 行缺少内容，已跳过`)
      continue
    }
    if (key === 'host') {
      block = { patterns: values, values: new Map() }
      blocks.push(block)
    } else if (key === 'match') {
      // Match conditions can run commands. Never evaluate them; skip up to the next Host.
      block = null
      warnings.push(`第 ${index + 1} 行的 Match 条件未解析`)
    } else if (key === 'include') {
      warnings.push(`第 ${index + 1} 行的 Include 未展开，其中的主机请手工添加`)
    } else if (block && SUPPORTED.has(key) && !block.values.has(key)) {
      block.values.set(key, key === 'proxycommand' ? match[2].trim() : values[0])
    }
  }

  const resolve = (alias: string): Omit<SshConfigHost, 'alias'> => {
    const found = new Map<string, string>()
    for (const { patterns, values } of blocks) {
      if (!applies(patterns, alias)) continue
      for (const [key, value] of values) if (!found.has(key)) found.set(key, value)
    }
    const port = Number(found.get('port') ?? 22)
    const proxied = ['proxyjump', 'proxycommand'].some((key) => {
      const value = found.get(key)
      return value !== undefined && value.toLowerCase() !== 'none'
    })
    const user = found.get('user')
    return {
      address: (found.get('hostname') ?? alias).replaceAll('%h', alias).replaceAll('%%', '%'),
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 22,
      ...(user ? { user } : {}),
      proxied,
    }
  }

  const aliases = new Set<string>()
  for (const { patterns } of blocks)
    for (const pattern of patterns) if (!/[*?!]/.test(pattern)) aliases.add(pattern)
  return {
    hosts: [...aliases].map((alias) => ({ alias, ...resolve(alias) })),
    warnings,
    resolve,
  }
}
