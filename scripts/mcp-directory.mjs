// Node 22.18+, no application build, dependency install or credentials required.
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { directoryListing, officialMetadata, encodeSnapshot } from '../src/shared/mcp-directory.ts'

const fields = (rows) =>
  Array.isArray(rows)
    ? rows.slice(0, 33).map(({ name, isRequired }) => ({ name, isRequired: isRequired === true }))
    : undefined

// Store only public metadata. Do not mirror server-provided values, defaults, arbitrary
// commands, README, icons, tokens, query strings or publisher extensions.
export function compactServer(server) {
  const entry = directoryListing(server, 'official')
  if (!entry) return
  const { id: name, label: title, version, description, repo } = entry
  const remotes = [],
    packages = []
  for (const option of entry.options) {
    const vars = fields(
      option.fields?.map((name) => ({ name, isRequired: option.required?.includes(name) })),
    )
    if (option.url && option.blocked && !option.blocked.includes('OAuth')) continue
    if (option.url)
      remotes.push({
        type: option.transport === 'http' ? 'streamable-http' : 'sse',
        url: option.url,
        headers: vars,
      })
    else {
      const npm = option.command === 'npx'
      const spec = option.args.at(-1)
      const i = spec.lastIndexOf(npm ? '@' : '==')
      packages.push({
        registryType: npm ? 'npm' : 'pypi',
        identifier: spec.slice(0, i),
        version: spec.slice(i + (npm ? 1 : 2)),
        transport: { type: 'stdio' },
        environmentVariables: vars,
        runtimeArguments: option.blocked ? [{}] : undefined,
      })
    }
  }
  return {
    name,
    title,
    description,
    version,
    repository: repo ? { url: 'https://github.com/' + repo } : undefined,
    remotes: remotes.length ? remotes : undefined,
    packages: packages.length ? packages : undefined,
  }
}

async function getPage(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(45000), redirect: 'error' })
      if (!response.ok) throw Error('Registry status ' + response.status)
      return await response.json()
    } catch (error) {
      if (attempt >= 4) throw error
      await delay(3000 * 2 ** attempt)
    }
  }
}

export async function synchronize(previous, page = getPage, now = new Date()) {
  const data = new Map(previous?.servers.map((s) => [s.name, s]))
  const url = new URL(
    'https://registry.modelcontextprotocol.io/v0.1/servers?version=latest&limit=100',
  )
  if (previous) {
    url.searchParams.set(
      'updated_since',
      new Date(Date.parse(previous.updated) - 3600000).toISOString(),
    )
    url.searchParams.set('include_deleted', 'true')
  }
  const cursors = new Set()
  for (;;) {
    const response = await page(url)
    if (!Array.isArray(response.servers) || !response.metadata)
      throw Error('Incomplete registry response')
    for (const row of response.servers) {
      const meta = officialMetadata(row)
      if (meta.isLatest === false) continue
      if (meta.status === 'deleted' || meta.status === 'deprecated') {
        data.delete(row.server.name)
        continue
      }
      if (meta.status !== 'active') continue
      const item = compactServer(row.server)
      if (item) data.set(item.name, item)
    }
    const next = response.metadata.nextCursor
    if (!next) break
    if (typeof next !== 'string' || cursors.has(next) || cursors.size >= 4000)
      throw Error('Invalid registry pagination')
    cursors.add(next)
    url.searchParams.set('cursor', next)
  }
  return {
    schema: 1,
    updated: now.toISOString(),
    servers: [...data.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] || 'catalog.ndjson'
  const old = await readFile(file, 'utf8').then(
    (text) => {
      const [header, ...lines] = text.trimEnd().split('\n')
      const meta = JSON.parse(header)
      if (meta.schema !== 1 || meta.count !== lines.length) return
      return { ...meta, servers: lines.map((line) => JSON.parse(line)) }
    },
    (e) => {
      if (e.code !== 'ENOENT') throw e
    },
  )
  const fresh = await synchronize(new Date().getUTCDay() === 0 ? undefined : old)
  if (fresh.servers.length < Math.max(100, (old?.servers.length || 0) * 0.7))
    throw Error('Incomplete catalog')
  const json = encodeSnapshot(fresh)
  if (Buffer.byteLength(json) > 90 * 1024 * 1024) throw Error('Catalog too large')
  await writeFile(file, json)
  console.log(fresh.servers.length, 'active entries')
}
