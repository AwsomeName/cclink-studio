import { createHash } from 'node:crypto'
import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import type { WebContents } from 'electron'
import { z } from 'zod'
import type { BrowserSessionDiagnostics } from './browser-session-diagnostics'

type Binding = { accountId: string | null; profileId: string | null }
export type LoginTraceOptions = {
  file: string
  resolve: (binding: Binding) => { accountId: string; profileId: string; entryUrl: string } | null
}

const LIMIT = 48
/** 落盘仍保留 48 条；报告只列近 2 小时，且本次与此前运行各有上限。 */
const REPORT_RECENT_MS = 2 * 3600000
const REPORT_LIMIT = 15
const count = z.number().int().nonnegative()
const timestamp = count.max(8640000000000000)
const origin = z
  .string()
  .max(280)
  .refine((value) => webOrigin(value) === value)
const alias = z.string().regex(/^[a-f0-9]{12}$/)
const cookies = z.object({
  persistent: count,
  temporary: count,
  likelyPersistent: count,
  likelyTemporary: count,
  expiry: timestamp.nullable(),
  removal: z.enum(['explicit', 'overwrite', 'expired', 'evicted', 'expired-overwrite']).nullable(),
  removedAt: timestamp.nullable(),
})
const eventSchema = z.object({
  at: timestamp,
  phase: z.enum(['绑定账号', '导航开始', '加载完成', '页内导航', '关闭页面', '请求被拒', '导出时']),
  account: alias,
  profile: alias.nullable(),
  matches: z.boolean(),
  persistent: z.boolean(),
  view: count,
  entry: origin,
  page: origin,
  status: count.nullable(),
  deniedOrigin: origin.nullable(),
  current: cookies.nullable(),
  saved: cookies.nullable(),
  storage: z.tuple([count.nullable(), count.nullable()]).nullable(),
})
type Sample = z.infer<typeof eventSchema>
type Phase = Sample['phase']

function webOrigin(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin
  } catch {
    /* Blank or destroyed page. */
  }
  return null
}

function fingerprint(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 12)
}

function formatCookies(data: Sample['current']): string {
  if (!data) return '读取失败'
  const expiry = data.expiry ? new Date(data.expiry).toISOString() : '无'
  const removal =
    data.removal && data.removedAt
      ? ` 最近移除=${data.removal}@${new Date(data.removedAt).toISOString()}`
      : ''
  return `${data.persistent}/${data.temporary} 疑似登录=${data.likelyPersistent}/${data.likelyTemporary} 最早到期=${expiry}${removal}`
}

function line(s: Sample): string {
  return [
    `- ${new Date(s.at).toISOString()} · ${s.phase} · View=${s.view} 账号=${s.account} 环境=${s.profile ?? '默认'} 匹配=${s.matches} 持久分区=${s.persistent}`,
    `入口=${s.entry} 页面=${s.page}${s.status ? ' HTTP=' + s.status : ''}${s.deniedOrigin ? ' 请求源=' + s.deniedOrigin : ''}`,
    '页面 Cookie ' + formatCookies(s.current),
    '入口 Cookie ' + formatCookies(s.saved),
    `localStorage=${s.storage?.[0] ?? '未知'} sessionStorage=${s.storage?.[1] ?? '未知'}`,
  ].join(' · ')
}

// Only counts in an isolated world. Never enumerate keys, read values, or navigate a hidden page.
async function storageCounts(wc: WebContents, url: string): Promise<Sample['storage']> {
  try {
    const result: unknown = await wc.executeJavaScriptInIsolatedWorld(1988, [
      {
        code: `['localStorage','sessionStorage'].map(key => { try { return window[key].length } catch { return null } })`,
      },
    ])
    if (wc.isDestroyed() || wc.getURL() !== url) return null
    return eventSchema.shape.storage.safeParse(result).data ?? null
  } catch {
    return null
  }
}

async function bounded<T>(job: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      job,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1200)
      }),
    ])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Diagnostic history only. No alternate account state, no cookie writes or session creation. */
export class BrowserLoginTrace {
  private readonly samples: Sample[] = []
  private readonly previous: Promise<Sample[]>
  private readonly pending = new Set<Promise<void>>()
  private readonly lastBurst = new WeakMap<WebContents, Partial<Record<Phase, number>>>()
  private skipped = 0
  private writing?: Promise<void>
  private dirty = false
  private error = false

  constructor(
    private readonly options: LoginTraceOptions,
    private readonly diagnostics: BrowserSessionDiagnostics,
  ) {
    this.previous = this.readPrevious()
  }

  private async readPrevious(): Promise<Sample[]> {
    try {
      const file = this.options.file
      if ((await stat(file)).size > 128 * 1024) throw Error()
      const data = z
        .array(eventSchema)
        .max(LIMIT)
        .parse(JSON.parse(await readFile(file, 'utf8')))
      return data.filter((s) => s.at >= Date.now() - 7 * 86400000)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.error = true
      return []
    }
  }

  private async persist(): Promise<void> {
    const previous = await this.previous
    const file = this.options.file
    while (this.dirty) {
      this.dirty = false
      try {
        const tail = [...previous, ...this.samples].slice(-LIMIT)
        await writeFile(file + '.tmp', JSON.stringify(tail), { mode: 0o600 })
        await rename(file + '.tmp', file)
      } catch {
        this.error = true
      }
    }
    this.writing = undefined
  }

  record(
    wc: WebContents,
    binding: Binding,
    phase: Phase,
    url?: string,
    status?: number,
    deniedUrl?: string,
  ): void {
    if (this.pending.size >= 32) {
      this.skipped++
      return
    }
    if (phase === '页内导航' || phase === '请求被拒') {
      const last = this.lastBurst.get(wc) ?? {}
      if (Date.now() - (last[phase] ?? 0) < 500) return
      last[phase] = Date.now()
      this.lastBurst.set(wc, last)
    }
    const job = this.sample(wc, binding, phase, url, status, deniedUrl)
      .then((sample) => {
        if (!sample) return
        this.samples.push(sample)
        this.samples.sort((a, b) => a.at - b.at)
        if (this.samples.length > LIMIT) this.samples.shift()
        this.dirty = true
        this.writing ??= this.persist()
      })
      .catch(() => {
        this.error = true
      })
      .finally(() => this.pending.delete(job))
    this.pending.add(job)
  }

  private async sample(
    wc: WebContents,
    binding: Binding,
    phase: Phase,
    url?: string,
    status?: number,
    deniedUrl?: string,
  ): Promise<Sample | null> {
    const account = this.options.resolve(binding)
    if (!account || wc.isDestroyed()) return null
    const raw = url || wc.getURL()
    const page = webOrigin(raw)
    const entry = webOrigin(account.entryUrl)
    if (!page || !entry) return null
    const at = Date.now()
    const view = wc.id
    const session = wc.session
    const persistent = session.isPersistent()
    const profileId = binding.profileId
    const summary = async (target: string): Promise<Sample['current']> => {
      const data = await this.diagnostics.describe(session, profileId, target, false)
      if (data.errorMessage !== undefined) return null
      const likely = data.likelyAuthCookies
      const expiry = likely
        .flatMap((c) => (c.expiresAt ? [c.expiresAt] : []))
        .sort((a, b) => a - b)[0]
      const removed = data.recentCookieChanges.filter((c) => c.removed && c.likelyAuth).at(-1)
      return {
        persistent: data.persistentCookieCount,
        temporary: data.cookieCount - data.persistentCookieCount,
        likelyPersistent: likely.filter((c) => !c.session).length,
        likelyTemporary: likely.filter((c) => c.session).length,
        expiry: expiry ?? null,
        removal: cookies.shape.removal.safeParse(removed?.cause).data ?? null,
        removedAt: removed?.timestamp ?? null,
      }
    }
    const currentJob = bounded(summary(raw))
    const [current, saved, storage] = await Promise.all([
      currentJob,
      raw === account.entryUrl ? currentJob : bounded(summary(account.entryUrl)),
      phase === '导航开始' || phase === '关闭页面' ? null : bounded(storageCounts(wc, raw)),
    ])
    return eventSchema.parse({
      at,
      phase,
      view,
      page,
      entry,
      current,
      saved,
      storage,
      persistent,
      status: status && status > 0 ? status : null,
      deniedOrigin: deniedUrl ? webOrigin(deniedUrl) : null,
      account: fingerprint(account.accountId),
      profile: profileId ? fingerprint(profileId) : null,
      matches: account.profileId === profileId,
    })
  }

  async flush(): Promise<void> {
    await Promise.all([...this.pending])
    if (this.writing) await bounded(this.writing)
  }

  async report(views: Array<{ wc: WebContents; binding: Binding }>): Promise<string[]> {
    // A large group of ordinary tabs should not displace the account being diagnosed.
    views.sort(
      (a, b) => Number(Boolean(b.binding.accountId)) - Number(Boolean(a.binding.accountId)),
    )
    const live = await Promise.all(
      views
        .slice(0, 32)
        .map(({ wc, binding }) => this.sample(wc, binding, '导出时').catch(() => null)),
    )
    const previous = await this.previous
    const since = Date.now() - REPORT_RECENT_MS
    const recent = (samples: Sample[]) => samples.filter((s) => s.at >= since).slice(-REPORT_LIMIT)
    const current = recent(this.samples)
    const earlier = recent(previous)
    return [
      '- 仅统计账号页。匹配表示网页环境与保存的账号一致。Cookie 数量按持久/会话排列，疑似登录按名称推测。存储为条目数，未知不代表为空。HTTP 状态不能单独证明登录失效。',
      ...(this.skipped ? [`- 采样繁忙，跳过 ${this.skipped} 个事件`] : []),
      ...(this.error ? ['- 部分记录采集或读写失败'] : []),
      `- 当前原生网页 ${views.length} 个（最多采样 32 个），含后台页`,
      ...live.flatMap((s) => (s ? [line(s)] : [])),
      `- 本次运行最近 ${current.length} 条（近 2 小时，共留存 ${this.samples.length} 条）`,
      ...current.map(line),
      `- 此前运行最近 ${earlier.length} 条（近 2 小时，共留存 ${previous.length} 条）`,
      ...earlier.map(line),
    ]
  }
}
