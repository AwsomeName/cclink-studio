import { stripVTControlCharacters } from 'node:util'
import { colabId, type ColabSession, type ColabUsage } from '../../shared/colab-compute'
import { sanitizeDiagnosticText } from '../../shared/diagnostics'

export function diagnostic(raw: string) {
  return sanitizeDiagnosticText(
    stripVTControlCharacters(raw)
      .replace(/https?:\/\/\S+/gi, '[URL]')
      .replace(/ya29\.[\w.-]+/g, '[REDACTED]')
      .trim(),
    1200,
  )
}
function invalid(raw: string): never {
  throw new Error('无法识别 colab 输出 · ' + (diagnostic(raw) || '空响应'))
}
// The upstream update checker prints banners to stdout, even for machine probes.
function lines(raw: string) {
  return stripVTControlCharacters(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !/^(?:\[colab\]\s*)?(?:warning:|notice:|\[warning\])/i.test(l) &&
        !/^\[colab\]\s+(?:A new version of Colab CLI is available:|You can run |Run '.+' to update\.|To silence this check,|Failed to check for updates:|Colab CLI is up to date)/i.test(
          l,
        ),
    )
}
export function parseVersion(raw: string) {
  const line = lines(raw).find((l) =>
    /^(?:version:|(?:google[- ])?colab(?:[- ]cli)?\s+|v?\d+\.)/i.test(l),
  )
  const version = line?.match(/\d+\.\d+(?:\.\d+)?/)?.[0]
  if (!version) invalid(raw)
  return version
}
export function missingSession(raw: string, id: string) {
  const data = lines(raw)
  return (
    data.length === 1 &&
    /^(?:\[colab\]\s*)?Session ['"]([^'"]+)['"] not found\.?$/i.exec(data[0])?.[1] === id
  )
}
export function authRequired(raw: string) {
  return /not (?:logged|signed) in|unauthenticated|authentication required|please (?:log|sign) in|invalid[_ ](?:grant|token)|^(?:expired|revoked)$|\b(?:credentials?|token|session|grant)\b[^\n@]{0,100}\b(?:expired|revoked)\b|to authorize colab-cli|authorization code|no credentials|credentials have no access token|tokeninfo returned HTTP (?:400|401)|^expires in:\s*(?:-\d+|0)(?!\d)/im.test(
    lines(raw).join('\n'),
  )
}
export function parseWhoami(raw: string) {
  if (authRequired(raw)) return { authenticated: false } as const
  const emails = lines(raw).flatMap((l) => {
    const match = /^(?:Email:\s*|Logged in as:?\s*)?([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)$/i.exec(l)
    return match ? [match[1]] : []
  })
  if (emails.length !== 1) invalid(raw)
  return { authenticated: true, email: emails[0] } as const
}
export function parseUsage(raw: string): ColabUsage {
  const data = lines(raw)
  function field(label: string, pattern: RegExp) {
    const rows = data.filter((l) => l.toLowerCase().startsWith(label))
    const value =
      rows.length === 1 ? pattern.exec(rows[0].slice(label.length).trim())?.[1] : undefined
    if (!value || !Number.isFinite(Number(value))) invalid(raw)
    return Number(value)
  }
  const assignments = field('active assignments:', /^(\d+)$/)
  if (!Number.isSafeInteger(assignments)) invalid(raw)
  return {
    balance: field('current balance:', /^(-?\d+(?:\.\d+)?)\s+compute units$/i),
    rate: field('usage rate:', /^(\d+(?:\.\d+)?)\s*\/hr$/i),
    assignments,
  }
}
export function parseSessions(raw: string): ColabSession[] {
  const rows = lines(raw).filter(
    (l) =>
      !/^(?:\[colab\]\s*)?(?:Active )?Sessions(?: on server)?:?$/i.test(l) &&
      !/^\[?(?:session )?name\]?\s*\|?\s*endpoint\s*\|?\s*hardware\s*\|?\s*shape\s*\|?\s*variant(?:\s*\|?\s*status)?$/i.test(
        l,
      ) &&
      !/^[-=| ]+$/.test(l),
  )
  if (
    rows.length === 1 &&
    /^(?:\[colab\] )?No active sessions(?: found on server)?\.?$/i.test(rows[0])
  )
    return []
  if (!rows.length) invalid(raw)
  const ids = new Set<string>()
  return rows.map((line) => {
    const m =
      /^\[([^\]]+)\]\s+(\S+)\s*\|\s*Hardware:\s*([^|]+?)\s*\|\s*Shape:\s*([^|]+?)\s*\|\s*Variant:\s*([^|]+?)(?:\s*\|\s*Status:\s*([^|]+))?$/.exec(
        line,
      )
    if (!m) invalid(raw)
    const [, name, endpoint, hardware, shape, variant, status] = m
    if (
      !colabId.safeParse(endpoint).success ||
      ids.has(endpoint) ||
      (name !== '?' && !colabId.safeParse(name).success) ||
      ![hardware, shape, variant].every((v) => v.trim())
    )
      invalid(raw)
    ids.add(endpoint)
    return { name, endpoint, hardware, shape, variant, status, orphan: name === '?' }
  })
}
