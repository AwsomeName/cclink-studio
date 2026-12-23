import { DatabaseSync } from 'node:sqlite'
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryAccount } from './cloudflare'
import { address, type Deployment } from '../../shared/personal-memory'
import { readerSource } from './reader'

const account = 'a'.repeat(32)
const owner = 'reader@example.org'
const make = (): Deployment => ({
  name: 'studio-memory-' + '1'.repeat(24),
  email: owner,
  account,
  existing: false,
  step: 0,
})
const client = new MemoryAccount(account, () => 'dummy-test-value')
const team = 'example.cloudflareaccess.com'
const success = (result: unknown) => Response.json({ success: true, result })
const close: DatabaseSync[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  close.splice(0).forEach((db) => db.close())
})
function fixture() {
  const db = new DatabaseSync(':memory:')
  close.push(db)
  const name = make().name
  const app = {
    name,
    id: randomUUID(),
    type: 'self_hosted',
    aud: 'b'.repeat(64),
    domain: name + '.example.workers.dev',
  }
  const database = { name, uuid: randomUUID() }
  const policy: unknown[] = []
  const version_id = randomUUID()
  const state = {
    created: 0,
    published: 0,
    script: '',
    route: false,
    broken: false,
    denied: false,
    private: true,
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.split(account + '/')[1]
    if (!path) {
      expect(init.headers).toBeUndefined()
      expect(url).toBe('https://' + app.domain)
      return state.private
        ? Response.redirect('https://' + team + '/cdn-cgi/access/login', 302)
        : new Response('public')
    }
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer dummy-test-value')
    if (path === 'access/organizations') return success({ auth_domain: team })
    if (path === 'workers/subdomain') return success({ subdomain: 'example' })
    if (path === 'workers/scripts') return success(state.script ? [{ id: name }] : [])
    if (path === 'd1/database') {
      if (state.denied) return new Response('denied', { status: 403 })
      if (init.body) {
        state.created++
        return success(database)
      }
      return success(state.created ? [database] : [])
    }
    if (path === 'd1/database/' + database.uuid + '/query') {
      const { sql, params } = JSON.parse(String(init.body))
      expect(params.every((p: unknown) => typeof p === 'string')).toBe(true)
      const stmt = db.prepare(sql)
      if (sql.startsWith('SELECT'))
        return success([{ success: true, results: stmt.all(...params) }])
      stmt.run(...params)
      return success([{ success: true }])
    }
    if (path === 'access/apps') return success(init.body ? app : [])
    if (path === 'access/apps/' + app.id) return success(app)
    if (path === 'access/apps/' + app.id + '/policies') {
      if (init.body) {
        policy.push(JSON.parse(String(init.body)))
        return success({ id: randomUUID() })
      }
      return success(policy)
    }
    if (path === 'workers/scripts/' + name) {
      if (state.broken) return new Response('failed', { status: 500 })
      if (init.body instanceof FormData) {
        state.published++
        state.script = await (init.body.get('reader.mjs') as Blob).text()
        const meta = JSON.parse(String(init.body.get('metadata')))
        expect(meta.bindings[0].id).toBe(database.uuid)
        return success({})
      }
      if (!state.script) return new Response('', { status: 404 })
      const modules = new FormData()
      modules.set('reader.mjs', new Blob([state.script]), 'reader.mjs')
      return new Response(modules)
    }
    if (path.endsWith('/deployments'))
      return success({ deployments: [{ versions: [{ version_id, percentage: 100 }] }] })
    if (path.endsWith('/subdomain')) {
      if (init.body) state.route = true
      return success({ enabled: state.route, previews_enabled: false })
    }
    throw Error(path)
  })
  return { db, state, policy }
}
function reader(d: Deployment, db: DatabaseSync) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test' }
  const issuer = 'https://' + team
  const worker = runInNewContext(readerSource(d).replace('export default', 'globalThis.worker='), {
    fetch: async (url: string) => {
      expect(url).toBe(issuer + '/cdn-cgi/access/certs')
      return Response.json({ keys: [jwk] })
    },
    Request,
    Response,
    crypto,
    URL,
    TextEncoder,
    TextDecoder,
    atob,
  })
  const DB = {
    prepare(sql: string) {
      const stmt = db.prepare(sql)
      return {
        first: () => stmt.get(),
        bind: (...args: string[]) => ({ run: () => ({ meta: stmt.run(...args) }) }),
      }
    },
  }
  function token(email: string) {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const payload =
      encode({ kid: 'test', alg: 'RS256' }) +
      '.' +
      encode({ email, aud: [d.aud], type: 'app', exp: Date.now() / 1000 + 300, iss: issuer })
    return payload + '.' + sign('sha256', Buffer.from(payload), privateKey).toString('base64url')
  }
  return async (path: string, email = owner, method = 'GET'): Promise<Response> =>
    worker.fetch(
      new Request(address(d) + path, {
        method,
        headers: email ? { 'Cf-Access-Jwt-Assertion': token(email) } : {},
      }),
      { DB },
    )
}
it('reuses D1 after interruption and verifies access before the first snapshot, denies anonymous, wrong identity and writes', async () => {
  const { db, state, policy } = fixture()
  const d = make()
  state.denied = true
  const save = async () => {}
  await expect(client.deploy(d, save)).rejects.toThrow(/D1 编辑/)
  state.denied = false
  state.broken = true
  await expect(client.deploy(d, save)).rejects.toThrow()
  expect(d.step).toBe(2)
  state.broken = false
  state.private = false
  await expect(client.deploy(d, save)).rejects.toThrow(/匿名/)
  state.private = true
  await client.deploy(d, save)
  expect(state.created).toBe(1)
  expect(state.published).toBe(1)
  expect(state.script).not.toContain('dummy-test-value')
  expect(await client.confirm(d)).toBe(false)
  await expect(client.publish(d, 1, '[]', () => true)).rejects.toThrow()
  const get = reader(d, db)
  const link = '/verify?id=' + d.challenge
  expect((await get(link, '')).status).toBe(403)
  expect((await get(link, 'other@example.org')).status).toBe(403)
  expect((await get(link)).status).toBe(200)
  expect(await client.confirm(d)).toBe(0)
  expect(d.step).toBe(5)
  expect((await get(link)).status).toBe(410)
  expect((await get('/', owner, 'POST')).status).toBe(405)
  const body = JSON.stringify([
    { title: '周报', text: '先写结论<script>', folder: '写作', version: 1 },
  ])
  await client.publish(d, 2, body, () => true)
  expect(await (await get('/?q=周报')).text()).toContain('先写结论&lt;script&gt;')
  expect(await (await get('/?q=其他')).text()).not.toContain('先写结论')
  await client.publish(d, 3, '[]', () => true)
  await expect(client.publish(d, 2, body, () => true)).rejects.toThrow(/版本/)
  expect(await (await get('/')).text()).not.toContain('先写结论')
  policy.push({ name: d.name, decision: 'allow', include: [] })
  await expect(client.publish(d, 4, body, () => true)).rejects.toThrow(/配置/)
})
it('does not create anything while connecting to a missing existing service', async () => {
  const { state } = fixture()
  await expect(client.deploy({ ...make(), existing: true }, async () => {})).rejects.toThrow(/配置/)
  expect(state.created).toBe(0)
  expect(state.published).toBe(0)
})
