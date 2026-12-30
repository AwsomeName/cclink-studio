import { hubRepo, type HubProject } from '../../shared/project-hub'
import type { JournalSource } from '../../shared/hub-journal'

function registeredRepos(projects: HubProject[]) {
  const repos = new Map<string, string[]>()
  for (const p of projects) {
    if (p.archived || !p.repo || p.state === 'reserved' || p.state === 'unlinked') continue
    const repo = hubRepo.parse(p.repo).toLowerCase()
    repos.set(repo, [...new Set([...(repos.get(repo) ?? []), p.id])])
  }
  return repos
}

export function pendingSources(projects: HubProject[], previous: JournalSource[]): JournalSource[] {
  return Array.from(registeredRepos(projects), ([repo, ids]) => {
    const old = previous.find((s) => s.repo === repo)
    return {
      repo,
      projects: ids,
      head: old?.head,
      before: old?.head,
      branch: old?.branch ?? '',
      checked: 0,
      status: '未授权',
      detail: '',
      commits: [],
      docs: old?.docs,
      release: old?.release,
      summary: '',
      lastUpdate: old?.lastUpdate,
    }
  })
}
/**
 * Check a full Markdown document for actual secrets or embedded URL credentials without tripping
 * on ordinary Chinese/English prose like "密码：已支持清空" or "[官网](https://a.com)，使用@pkg".
 */
export function documentScanner() {
  const STRICT_URL_CREDENTIAL_RE =
    /(?:^|[\s(["'（【「：:=])(?:[a-z][a-z0-9+.-]*:\/\/|\/\/)(?!git@)[^\s/?#@|<>"'`)\]}，。、；：（）【】「」]+@/i
  const KNOWN_SECRET_TOKEN_RE =
    /\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?basic[ \t]+[A-Za-z0-9+/]|\bBearer[ \t]+[A-Za-z0-9._~+/-]{8,}|\b(?:github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|AIza[\w-]{35}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{16,})|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/i
  // Names may be qualified (DB_PASSWORD, AWS_SECRET_ACCESS_KEY) or Chinese, so `\b` is not enough.
  const CREDENTIAL_ASSIGNMENT_RE =
    /(?:(?<![A-Za-z0-9])(api[ _-]?key|(?:secret[_-]?)?access[ _-]?key|private[_-]?key|secret[_-]?key|password|passwd|secret|token)(?:[_-](?:prod|test|dev|staging|live))?|密码|口令|密钥|令牌|秘钥)[*_"'`]*[ \t]*([=:：])[ \t]*[*"'`]*((?:(?!["'`|<>])[\x21-\x7e]){8,})/gi
  const PLACEHOLDER_SECRET_RE =
    /^(?:sample|example|placeholder|changeme|your[_-]?.*|x{6,}|\*{6,}|test[_-]?token|dummy[_-]?.*)$/i

  function hasCredentialAssignment(text: string): boolean {
    for (const match of text.matchAll(CREDENTIAL_ASSIGNMENT_RE)) {
      const [all, name, separator, raw] = match
      const value = raw.replace(/[),.;:!?\]}]+$/, '')
      // Variables, Markdown links and addresses describe where a value lives, not the value.
      if (
        value.length < 8 ||
        PLACEHOLDER_SECRET_RE.test(value) ||
        /^(?:[$[({]|https?:)/i.test(value)
      )
        continue
      if (/[A-Za-z]/.test(value) && /\d/.test(value)) return true
      // Plain words after a Chinese name or colon are ordinary prose.
      const next = text[match.index! + all.length]
      if (
        name &&
        separator !== '：' &&
        /^[\w\-.+/]+$/.test(value) &&
        (value !== raw || !next || /[\s|`"']/.test(next))
      )
        return true
    }
    return false
  }

  return function hasActualDocumentSecret(text: string): boolean {
    if (text.includes('\0')) return true
    if (STRICT_URL_CREDENTIAL_RE.test(text)) return true
    if (KNOWN_SECRET_TOKEN_RE.test(text)) return true
    if (hasCredentialAssignment(text)) return true
    if (
      Array.from(text.matchAll(/\bBasic[ \t]+([A-Za-z0-9+/]+=*)/gi)).some(([, payload]) =>
        Buffer.from(payload, 'base64').includes(0x3a),
      )
    )
      return true
    return /\b(?:curl|wget|http|https)[ \t]+[^\r\n]*[ \t](?:-u[ \t]*|--user(?:=|[ \t]+))(?:"[^"\r\n]*:[^"\r\n]+"|'[^'\r\n]*:[^'\r\n]+'|[^\s"'\\:]+:[^\s"'\\$][^\s"'\\]*)/i.test(
      text,
    )
  }
}
export const hasActualDocumentSecret = documentScanner()
