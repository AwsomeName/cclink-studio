// Keep in sync with redact.py. A platform record ends a line, not necessarily a credential.
const mask = '[已隐藏]'
const field =
  /\b(?:authorization|cookie|(?:access|refresh)[ \t_-]*token|tokens?|password|secret|signature|api[ \t_-]*key|bearer)\b(?=(?:["']?[ \t]*[:=]|[ \t]*["']|[ \t]*$))|\b(?:api[ \t_-]*key|bearer)\b(?=[ \t])/gi
const basic = /\bbasic[ \t]+([a-z0-9+/]+={0,2})(?![a-z0-9+/=])/gi
const raw =
  /\b(?:ak-|as-|sk-|ghp_|github_pat_|hf_)[\w-]*|KG[AR]T_\S*|[a-f\d]{32}|(?:https?:\/\/|\/Users\/|\/home\/).*/gi
const markers = (
  'authorization cookie access_token refresh_token token password secret signature ' +
  'apikey api_key bearer kgat_ kgrt_ hf_ ak- as- sk- ghp_ github_pat_ ' +
  'https:// http:// /users/ /home/ -----begin'
).split(' ')
const prefixes = new Set(
  markers.flatMap((m) => Array.from({ length: m.length - 1 }, (_, i) => m.slice(0, i + 1))),
)
const marker = (line: string) => line.toLowerCase().replace(/^(api|access|refresh)[ \t_-]+/, '$1_')
function partial(line: string) {
  const suffix = line
    .slice(-256)
    .match(
      /\bbasic[ \t]+[a-z0-9+/]*={0,2}$|\b(?:api|access|refresh)[ \t_-]*[a-z]*$|\b[\w:/-]+$|[a-f0-9]+$/i,
    )?.[0]
  if (!suffix) return ''
  return prefixes.has(marker(suffix)) ||
    /^[a-f0-9]{1,31}$/i.test(suffix) ||
    /^basic[ \t]/i.test(suffix)
    ? suffix
    : ''
}

function filterBasic(original: string, value: string) {
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) return original
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes(':') ? mask : original
  } catch {
    return original
  }
}

function continuation(value: string) {
  value = value.trim()
  if (!value || /^(basic|bearer|''|"")$/i.test(value)) return 'value'
  if (/^['"]/.test(value) && !value.slice(1).replace(/\\./g, '').includes(value[0])) return value[0]
  return ''
}

export function redact(text: string, owner?: string) {
  const result: string[] = []
  let keyPrefix = '',
    pending = '',
    state = '',
    size = 0
  const lines = text.split('\n')
  for (const [index, record] of lines.entries()) {
    const scan = keyPrefix + record
    keyPrefix = scan.slice(-10)
    let line = record
    if (pending) {
      const candidate = pending + line
      const suffix = partial(pending) + line
      const label = marker(suffix)
      if (
        (partial(suffix) === suffix && !!suffix) ||
        (/^basic[ \t]/i.test(suffix) && suffix.replace(basic, filterBasic) !== suffix) ||
        markers.some((m) => label.startsWith(m)) ||
        /^[a-f0-9]{32}/i.test(suffix)
      )
        line = candidate
      else result.push(pending)
      pending = ''
    }
    size = state ? size + line.length : line.length
    if (size > 65536 || /-----BEGIN /i.test(scan)) {
      result.push(mask)
      break
    }
    if (state === 'value') {
      state = continuation(line.replace(/^[ \t:=]+/, '')) || 'fragment'
      continue
    }
    if (state === "'" || state === '"') {
      if (line.replace(/\\./g, '').includes(state)) state = ''
      continue
    }
    if (state === 'fragment') {
      if (/^[\w.+/-]*$/.test(line)) continue
      state = ''
    }
    if (
      index + 1 < lines.length &&
      partial(line) &&
      !line.match(field) &&
      !line.match(raw) &&
      line.replace(basic, filterBasic) === line
    ) {
      pending = line
      continue
    }
    for (const match of line.matchAll(field)) {
      const value = line
        .slice(match.index + match[0].length)
        .replace(/^["']?[ \t]*[:=]/, '')
        .trim()
      if (/^tokens?$/i.test(match[0]) && /^(?:\d+|'\d+'|"\d+")(?=[\s,;}\]]|$)/.test(value)) continue
      state = continuation(value) || 'fragment'
      line = line.slice(0, match.index) + mask
      break
    }
    if (/(?:KG[AR]T_|hf_|ak-|as-|sk-|ghp_|github_pat_)[\w-]*$/i.test(line)) state = 'fragment'
    result.push(line.replace(basic, filterBasic).replace(raw, mask))
  }
  if (pending) result.push(pending)
  const clean = result.join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  return owner ? clean.replace(new RegExp(owner, 'gi'), '***') : clean
}
