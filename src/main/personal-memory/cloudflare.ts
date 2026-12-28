import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { deployment, address, type Deployment } from '../../shared/personal-memory'
import { CloudError, request } from '../cloud-services/provider'
import { KnowledgeClient } from './knowledge'
import { readerSource } from './reader'

const uuid = z.string().uuid()
const dbSchema = z.object({ uuid, name: z.string() })
const appSchema = z.object({
  id: uuid,
  domain: z.string(),
  name: z.string(),
  aud: deployment.shape.aud.unwrap(),
  type: z.literal('self_hosted'),
})
function fail(message: string): never {
  throw new CloudError('memory', message)
}
function conflict(): never {
  fail('资源归属或配置与记录不一致，已停止。请核对账号和专用资源。')
}
export class MemoryAccount {
  constructor(
    private account: string,
    private token: () => string,
  ) {}
  knowledge(instance: string) {
    return new KnowledgeClient(this.account, instance, this.token)
  }
  private url(path: string) {
    return 'https://api.cloudflare.com/client/v4/accounts/' + this.account + '/' + path
  }
  private async call<T>(path: string, schema: z.ZodType<T>, body?: object, method?: 'PUT') {
    try {
      const raw = await request(this.url(path), this.token(), body, {
        method,
        create: method === 'PUT',
      })
      return z.object({ success: z.literal(true), result: schema }).parse(raw).result as T
    } catch (e) {
      if (e instanceof CloudError && ['http-403', 'http-401'].includes(e.code)) {
        const permission = path.startsWith('access/organizations')
          ? 'Access 组织读取和 Cloudflare One 开通状态'
          : path.startsWith('access/')
            ? 'Access 应用与策略编辑'
            : path.startsWith('workers/')
              ? 'Workers Scripts 编辑'
              : 'D1 编辑'
        fail('请在 Studio 设置中核对 ' + permission + ' 权限')
      }
      throw e
    }
  }
  private async optional<T>(read: () => Promise<T>) {
    try {
      return await read()
    } catch (e) {
      if (e instanceof CloudError && e.code === 'http-404') return
      throw e
    }
  }
  private async sql(d: Deployment, sql: string, params: (string | number)[] = []) {
    if (!d.db || d.account !== this.account) conflict()
    const reply = await this.call(
      'd1/database/' + d.db + '/query',
      z
        .array(
          z.object({
            success: z.literal(true),
            results: z.array(z.record(z.string(), z.unknown())).optional(),
          }),
        )
        .length(1),
      { sql, params: params.map(String) },
    )
    return reply[0].results ?? []
  }
  private async identity(d: Deployment) {
    if (this.account !== d.account) conflict()
    const team = await this.optional(() =>
      this.call('access/organizations', z.object({ auth_domain: deployment.shape.team.unwrap() })),
    )
    if (!team) return fail('请先在 Cloudflare One 开通团队和本人登录方式，再重试。')
    const schema = z.object({ subdomain: deployment.shape.domain.unwrap() })
    const workers = await this.optional(() => this.call('workers/subdomain', schema))
    if (!workers && (d.domain || d.existing)) conflict()
    const domain =
      workers ??
      (await this.call(
        'workers/subdomain',
        schema,
        { subdomain: 'studio-' + d.name.slice(-16) },
        'PUT',
      ))
    if ((d.domain && d.domain !== domain.subdomain) || (d.team && d.team !== team.auth_domain))
      conflict()
    d.domain = domain.subdomain
    d.team = team.auth_domain
  }
  private async database(d: Deployment, create: boolean) {
    const dbs = await this.call('d1/database?name=' + d.name, z.array(dbSchema))
    let db = dbs.find((v) => v.name === d.name)
    if (!db) {
      if (!create || d.db || d.existing) conflict()
      db = await this.call('d1/database', dbSchema, { name: d.name })
    } else if (!d.db && !d.existing) {
      const marker = await this.sql({ ...d, db: db.uuid }, 'SELECT name FROM memory_identity')
      if (marker[0]?.name !== d.name) conflict()
    }
    if (db.name !== d.name || (d.db && d.db !== db.uuid)) conflict()
    d.db = db.uuid
  }
  private async access(d: Deployment, create: boolean) {
    const domain = new URL(address(d)).hostname
    const path = 'access/apps'
    let app = d.app
      ? await this.call(path + '/' + d.app, appSchema)
      : (await this.call(path + '?domain=' + domain, z.array(z.unknown())))
          .map((a) => appSchema.safeParse(a).data)
          .find((a) => a?.domain === domain)
    if (!app) {
      if (!create || d.existing) conflict()
      app = await this.call(path, appSchema, {
        name: d.name,
        type: 'self_hosted',
        domain,
        session_duration: '24h',
        app_launcher_visible: false,
      })
    }
    if (
      app.name !== d.name ||
      app.domain !== domain ||
      (d.app && d.app !== app.id) ||
      (d.aud && d.aud !== app.aud)
    )
      conflict()
    d.app = app.id
    d.aud = app.aud
  }
  private async policy(d: Deployment, create: boolean) {
    const path = 'access/apps/' + d.app + '/policies'
    const rules = z.array(
      z.object({
        name: z.string(),
        decision: z.string(),
        include: z.array(z.unknown()),
        exclude: z.array(z.unknown()).nullish(),
        require: z.array(z.unknown()).nullish(),
      }),
    )
    const list = () => this.call(path, rules)
    let rows = await list()
    if (!rows.length && create && !d.existing) {
      await this.call(path, z.object({ id: uuid }), {
        name: d.name,
        decision: 'allow',
        precedence: 1,
        include: [{ email: { email: d.email } }],
      })
      rows = await list()
    }
    const rule = rows[0]
    if (
      rows.length !== 1 ||
      rule.decision !== 'allow' ||
      rule.name !== d.name ||
      rule.require?.length ||
      rule.exclude?.length ||
      !z
        .tuple([z.strictObject({ email: z.object({ email: z.literal(d.email) }) })])
        .safeParse(rule.include).success
    )
      conflict()
  }
  private async script(d: Deployment, create: boolean) {
    const path = 'workers/scripts/' + d.name
    const source = readerSource(d)
    const read = () => request(this.url(path), this.token(), undefined, { script: true })
    let current = await this.optional(read)
    if (current === undefined) {
      if (!create || d.worker || d.existing) conflict()
      const data = new FormData()
      data.set(
        'metadata',
        JSON.stringify({
          main_module: 'reader.mjs',
          compatibility_date: '2025-09-01',
          bindings: [{ type: 'd1', name: 'DB', id: d.db }],
        }),
      )
      data.set(
        'reader.mjs',
        new Blob([source], { type: 'application/javascript+module' }),
        'reader.mjs',
      )
      await this.call(path, z.unknown(), data, 'PUT')
      current = await read()
    }
    if (current !== source) conflict()
    const versions = await this.call(
      path + '/deployments',
      z.object({
        deployments: z
          .array(
            z.object({ versions: z.array(z.object({ version_id: uuid, percentage: z.number() })) }),
          )
          .min(1),
      }),
    )
    const active = versions.deployments[0].versions
    if (
      active.length !== 1 ||
      active[0].percentage !== 100 ||
      (d.worker && active[0].version_id !== d.worker)
    )
      conflict()
    d.worker = active[0].version_id
  }
  private async route(d: Deployment, create: boolean) {
    const path = 'workers/scripts/' + d.name + '/subdomain'
    const schema = z.object({ enabled: z.boolean(), previews_enabled: z.boolean().optional() })
    const read = () => this.call(path, schema)
    let state = await read()
    if ((!state.enabled || state.previews_enabled) && create && !d.existing) {
      await this.call(path, z.unknown(), { enabled: true, previews_enabled: false })
      state = await read()
    }
    if (!state.enabled || state.previews_enabled) conflict()
    const response = await fetch(address(d), {
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (
      !(
        response.status === 302 &&
        location &&
        new URL(location, address(d)).origin === 'https://' + d.team
      )
    )
      fail('匿名访问未确认被 Cloudflare Access 拦截，请检查策略或等待生效后重试。')
  }
  async deploy(d: Deployment, save: () => Promise<void>) {
    const checkpoint = async (step: number) => {
      d.step = step
      await save()
    }
    await this.identity(d)
    await this.call('access/apps?per_page=5', z.array(z.unknown()))
    const scripts = await this.call('workers/scripts', z.array(z.object({ id: z.string() })))
    const exists = scripts.some((script) => script.id === d.name)
    if (exists && !d.db && !d.existing) conflict()
    if (!exists && (d.worker || d.existing)) conflict()
    await checkpoint(1)
    await this.database(d, true)
    await save()
    if (!d.existing) {
      await this.sql(d, 'CREATE TABLE IF NOT EXISTS memory_identity(name TEXT PRIMARY KEY)')
      await this.sql(d, 'INSERT OR IGNORE INTO memory_identity VALUES(?)', [d.name])
      await this.sql(
        d,
        'CREATE TABLE IF NOT EXISTS memory_snapshot(id INTEGER PRIMARY KEY,revision INTEGER,body TEXT)',
      )
      await this.sql(
        d,
        'CREATE TABLE IF NOT EXISTS memory_probe(id TEXT PRIMARY KEY,expires INTEGER,seen INTEGER)',
      )
    }
    const identity = await this.sql(d, 'SELECT name FROM memory_identity')
    if (identity.length !== 1 || identity[0].name !== d.name) conflict()
    await checkpoint(2)
    await this.access(d, true)
    await save()
    await this.script(d, !exists)
    await checkpoint(3)
    await this.policy(d, true)
    await this.route(d, true)
    await checkpoint(4)
    await this.sql(d, 'DELETE FROM memory_probe WHERE expires<=?', [Date.now()])
    d.challenge = randomUUID()
    await this.sql(d, 'INSERT INTO memory_probe VALUES(?,?,0)', [d.challenge, Date.now() + 600000])
    await save()
  }
  async confirm(d: Deployment) {
    if (!d.challenge || d.step !== 4) conflict()
    const id = d.challenge
    const row = await this.sql(d, 'SELECT seen FROM memory_probe WHERE id=? AND expires>?', [
      id,
      Date.now(),
    ])
    if (!row.length) fail('本人登录验证已超时，请重试。')
    if (row[0].seen !== 1) return false
    await this.sql(d, 'DELETE FROM memory_probe WHERE id=?', [id])
    if ((await this.sql(d, 'SELECT seen FROM memory_probe WHERE id=?', [id])).length) conflict()
    await this.check(d)
    const prior = await this.sql(d, 'SELECT revision,body FROM memory_snapshot WHERE id=1')
    if (prior.length && prior[0].body !== '[]') fail('该阅读服务已有记忆，请先在原设备撤回。')
    d.challenge = undefined
    d.step = 5
    return Number(prior[0]?.revision ?? 0)
  }
  private async check(d: Deployment) {
    await this.identity(d)
    await this.database(d, false)
    await this.access(d, false)
    await this.script(d, false)
    await this.policy(d, false)
    await this.route(d, false)
  }
  async publish(d: Deployment, revision: number, body: string, valid: () => boolean) {
    if (d.step !== 5 || !d.worker || !d.db || !d.domain || !d.app || !d.aud || !d.team) conflict()
    await this.check(d)
    if (!valid()) fail('同步范围已变化，将按新范围重试。')
    await this.sql(
      d,
      'INSERT INTO memory_snapshot VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body=excluded.body WHERE excluded.revision>memory_snapshot.revision',
      [revision, body],
    )
    const row = await this.sql(d, 'SELECT revision,body FROM memory_snapshot WHERE id=1')
    if (row[0]?.revision !== revision || row[0]?.body !== body)
      fail('云端版本不符，未确认同步，请核对是否有其他设备写入。')
  }
}
