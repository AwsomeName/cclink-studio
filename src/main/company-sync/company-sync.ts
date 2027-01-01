/**
 * Company records and accounts in project sync (ADR 0026 §8).
 *
 * The SQLite databases stay the only source of truth, owned by CompanyWorkspaceService and
 * CompanyAccountsService. Each round this module exports every row into a sync copy — one
 * single-line JSON file per row under `.cclink-studio/shared/company/` — so Git merges records
 * one by one, and reads incoming changes back in one transaction across both databases. Nothing else reads
 * the copy.
 */
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  SUPPORTED_VERSIONS,
  type CompanyWorkspaceService,
  type CompanyWorkspaceTarget,
} from '../company-workspace/company-workspace-service'
import {
  DATABASE_VERSION as ACCOUNTS_VERSION,
  type CompanyAccountsService,
} from '../company-accounts/company-accounts-service'
import { GitBackupError } from '../git-backup/git-backup-error'
import { SyncDataError } from '../git/sync-transfer-error'
import type { ScopedGit } from '../git/sync-diary'

export const COMPANY_COPY_DIR = '.cclink-studio/shared/company'
export const COMPANY_COPY_FORMAT = 1
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const STATE_FILE = '.cclink-studio/company-sync.json'

type Row = Record<string, unknown>
type DbName = 'company' | 'accounts'

interface TableSpec {
  db: DbName
  table: string
  /** First company.sqlite user_version containing this table (default 1). */
  since?: number
  key: string[]
  /** Shown in conflicts and counts. */
  label: string
  /** Columns pointing at another synced table, rewritten when duplicates are merged. */
  refs?: Record<string, string>
  /** Natural unique key used to recognise the same item created on two computers. */
  natural?: string
}

/** Parents before children; read-in runs with deferred foreign keys anyway. */
export const COMPANY_TABLES: TableSpec[] = [
  { db: 'company', table: 'business_projects', key: ['id'], label: '业务项目' },
  {
    db: 'company',
    table: 'resource_links',
    key: ['id'],
    label: '资料关联',
    refs: { business_id: 'company.business_projects' },
  },
  {
    db: 'company',
    table: 'customer_cases',
    since: 2,
    key: ['id'],
    label: '客户与售后',
    refs: { business_id: 'company.business_projects' },
  },
  { db: 'company', table: 'decisions', since: 3, key: ['id'], label: '经营决策' },
  { db: 'accounts', table: 'settings', key: ['key'], label: '账目设置' },
  { db: 'accounts', table: 'projects', key: ['id'], label: '账目归属', natural: 'name' },
  { db: 'accounts', table: 'import_batches', key: ['id'], label: '导入批次' },
  { db: 'accounts', table: 'documents', key: ['id'], label: '流水原件', natural: 'hash' },
  {
    db: 'accounts',
    table: 'records',
    key: ['id'],
    label: '流水',
    natural: 'source_key',
    refs: { project_id: 'accounts.projects', import_batch_id: 'accounts.import_batches' },
  },
  {
    db: 'accounts',
    table: 'record_documents',
    key: ['record_id', 'document_id', 'role'],
    label: '流水与原件',
    refs: { record_id: 'accounts.records', document_id: 'accounts.documents' },
  },
  {
    db: 'accounts',
    table: 'record_events',
    key: ['id'],
    label: '流水修改历史',
    refs: { record_id: 'accounts.records' },
  },
]

/** prepare creates a missing database, upgrades older versions and rejects unsupported ones. */
export interface CompanyDatabases {
  company: { path: string; prepare(): Promise<void> }
  accounts: { path: string; documents: string; prepare(): Promise<void> }
  /** Lets open views refresh after a read-in. */
  changed?(): void
}

export function companyDatabases(
  root: string,
  target: CompanyWorkspaceTarget,
  services: {
    company: () => CompanyWorkspaceService | null
    accounts: () => CompanyAccountsService | null
  },
): CompanyDatabases {
  const ledger = join(root, '.cclink-studio', 'company-accounts')
  return {
    company: {
      path: join(root, '.cclink-studio', 'company-workspace', 'company.sqlite'),
      async prepare() {
        const service = services.company()
        if (!service) throw Error('公司服务未就绪')
        await service.ensureDatabaseForSync(target)
      },
    },
    accounts: {
      path: join(ledger, 'accounts.sqlite'),
      documents: join(ledger, 'documents'),
      async prepare() {
        const service = services.accounts()
        if (!service) throw Error('公司账目服务未就绪')
        service.initializeForWorkspace(root)
      },
    },
  }
}

export interface CompanySyncCounts {
  received: Record<string, number>
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/

export function rowFile(spec: TableSpec, row: Row): string {
  const key = spec.key.map((k) => String(row[k]))
  const name =
    key.length === 1 && SAFE_ID.test(key[0])
      ? key[0]
      : createHash('sha256').update(JSON.stringify(key)).digest('hex')
  return `${COMPANY_COPY_DIR}/records/${spec.db}/${spec.table}/${name}.json`
}

/** One line, sorted keys: any two edits of the same row meet on the same line. */
export function serializeRow(spec: TableSpec, row: Row): string {
  const sorted = Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((k) => [k, row[k]]),
  )
  return JSON.stringify({ table: spec.table, row: sorted }) + '\n'
}

function parseRowFile(text: string): { table: string; row: Row } {
  const value = JSON.parse(text) as { table?: unknown; row?: unknown }
  if (typeof value.table !== 'string' || !value.row || typeof value.row !== 'object')
    throw Error('同步副本中的记录格式无效')
  return { table: value.table, row: value.row as Row }
}

function specForPath(path: string): TableSpec | null {
  const m =
    /^\.cclink-studio\/shared\/company\/records\/(company|accounts)\/([a-z_]+)\/[^/]+\.json$/.exec(
      path,
    )
  return m ? (COMPANY_TABLES.find((s) => s.db === m[1] && s.table === m[2]) ?? null) : null
}

/** Allowed paths inside the company sync copy (path policy). */
export function isCompanyCopyPathStrict(path: string): boolean {
  return (
    path === `${COMPANY_COPY_DIR}/manifest.json` ||
    Boolean(specForPath(path)) ||
    /^\.cclink-studio\/shared\/company\/originals\/[0-9a-f]{64}$/.test(path)
  )
}

/** Field-by-field view of a conflicted record for the conflict page. */
export function describeRecordConflict(
  path: string,
  local: string,
  remote: string,
): { label: string; fields: Array<{ name: string; local: string; remote: string }> } | null {
  const spec = specForPath(path)
  if (!spec) return null
  try {
    const a = parseRowFile(local).row
    const b = parseRowFile(remote).row
    const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (n) => JSON.stringify(a[n]) !== JSON.stringify(b[n]),
    )
    const show = (v: unknown) => (v === null || v === undefined ? '' : String(v)).slice(0, 300)
    const title =
      a.customer ?? a.name ?? a.question ?? a.counterparty ?? a.purpose ?? a.original_name ?? ''
    return {
      label: `${spec.label}${title ? ' · ' + show(title).slice(0, 40) : ''}`,
      fields: names
        .slice(0, 30)
        .map((name) => ({ name, local: show(a[name]), remote: show(b[name]) })),
    }
  } catch {
    return null
  }
}

interface LocalState {
  companyId?: string
  /** Git tree of the copy that the databases reflect. */
  importedTree?: string
}

async function readState(root: string): Promise<LocalState> {
  try {
    return JSON.parse(await readFile(join(root, STATE_FILE), 'utf8')) as LocalState
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}
async function writeState(root: string, state: LocalState): Promise<void> {
  const file = join(root, STATE_FILE)
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;')
  return db
}

type ImportTable = TableSpec & { schema: 'main' | 'ledger' }
function tableColumns(db: DatabaseSync, { schema, table }: ImportTable): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as Row[]).map((r) => String(r.name)),
  )
}

/**
 * Hooks for one project sync round. `beforeCommit` reads in anything the databases have not yet
 * seen, then exports them; `afterUpdate` reads in what the merge brought.
 */
export function companySyncHooks(root: string, databases: CompanyDatabases) {
  const exists = (db: DbName) => existsSync(databases[db].path)
  // Scope preparation to a single hook. A subsequent merge may need a fresh check.
  const preparation = () => {
    const prepared = new Set<DbName>()
    return async (name: DbName) => {
      if (prepared.has(name)) return
      const { path } = databases[name]
      if (exists(name)) {
        if (realpathSync(path) !== path) throw Error('公司资料路径不能是符号链接')
        // SQLite can silently fall back to a read-only connection for current schemas.
        accessSync(path, constants.W_OK)
      }
      await databases[name].prepare()
      prepared.add(name)
    }
  }
  const asCompanyData = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof GitBackupError || error instanceof SyncDataError) throw error
      throw new SyncDataError(
        '读取或升级公司数据失败，本机数据保持原样：' +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      )
    }
  }
  const copyTree = async (git: ScopedGit, rev: string) =>
    (
      await git(['rev-parse', '--verify', '-q', `${rev}:${COMPANY_COPY_DIR}`]).catch((error) => {
        // rev-parse --verify -q returns 1 when there is no copy yet.
        if (
          error instanceof GitBackupError &&
          error.code === 'GIT_COMMAND_FAILED' &&
          error.details?.exitCode === 1
        )
          return ''
        throw error
      })
    ).trim()

  /**
   * Reads the copy changes between two trees of the copy directory into the databases. A row is
   * applied only when this computer still has what `fromTree` recorded (or already has the
   * incoming version); a row edited here meanwhile stops the read-in instead of being overwritten.
   */
  async function readIn(
    git: ScopedGit,
    fromTree: string,
    toTree: string,
    prepare: ReturnType<typeof preparation>,
  ) {
    const listing = (
      await git(['diff-tree', '-r', '--no-renames', '--name-status', '-z', fromTree, toTree])
    ).split('\0')
    const changes: Array<{ status: string; rel: string; path: string }> = []
    for (let i = 0; i + 1 < listing.length; i += 2)
      if (listing[i])
        changes.push({
          status: listing[i],
          rel: listing[i + 1],
          path: `${COMPANY_COPY_DIR}/${listing[i + 1]}`,
        })
    // diff-tree already tells us which blobs exist. A failed show of a required blob
    // (including exit 128) must stop the round with the original Git error.
    const show = (tree: string, rel: string) => git(['show', `${tree}:${rel}`])
    const manifest = JSON.parse(await show(toTree, 'manifest.json')) as {
      format?: number
      companyId?: string
    }
    if ((manifest.format ?? 0) > COMPANY_COPY_FORMAT)
      throw new SyncDataError(
        '另一台电脑的 Studio 更新，公司记录格式更新了。请先更新 Studio 再同步。',
      )
    const companyId = manifest.companyId
    if (manifest.format !== COMPANY_COPY_FORMAT || typeof companyId !== 'string' || !companyId)
      throw new SyncDataError('公司同步副本格式或身份无效，已暂停同步。')
    const state = await readState(root)
    if (state.companyId && state.companyId !== companyId)
      throw new SyncDataError('这个仓库里是另一家公司的记录，已暂停同步。请把仓库下载到新文件夹。')
    const byDb = new Map<
      DbName,
      Array<{ spec: TableSpec; status: string; before: string; text: string }>
    >()
    for (const change of changes) {
      const spec = specForPath(change.path)
      if (!spec) continue
      const { status, rel } = change
      const before = status === 'A' ? '' : await show(fromTree, rel)
      const text = status === 'D' ? '' : await show(toTree, rel)
      const items = byDb.get(spec.db) ?? []
      items.push({ spec, status, before, text })
      byDb.set(spec.db, items)
    }
    if (!byDb.size) return companyId
    for (const name of ['company', 'accounts'] as const)
      if (byDb.has(name) || exists(name)) await prepare(name)
    // One SQLite transaction for the entire incoming tree (ADR 0026 §8). Qualify all
    // tables explicitly: both databases contain a table named settings.
    const main = byDb.has('company') ? 'company' : 'accounts'
    const db = openDb(databases[main].path)
    const restored: string[] = []
    try {
      if (byDb.size === 2) db.prepare('ATTACH DATABASE ? AS ledger').run(databases.accounts.path)
      db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON;')
      const documents: Row[] = []
      for (const [dbName, items] of byDb) {
        const schema = dbName === main ? 'main' : 'ledger'
        const alias = new Map<string, Map<string, string>>()
        const order = (s: TableSpec) => COMPANY_TABLES.indexOf(s)
        // Deletions children-first, upserts parents-first.
        const deletions = items
          .filter((i) => i.status === 'D')
          .sort((a, b) => order(b.spec) - order(a.spec))
        const upserts = items
          .filter((i) => i.status !== 'D')
          .sort((a, b) => order(a.spec) - order(b.spec))
        for (const item of deletions) {
          const { before } = item
          const spec: ImportTable = { ...item.spec, schema }
          const { row } = parseRowFile(before)
          const current = currentRow(db, spec, row)
          if (!current) continue
          if (serializeRow(item.spec, current) !== before)
            throw Error('同步期间这台电脑改了同一条公司记录，请继续同步')
          db.prepare(
            `DELETE FROM ${schema}.${spec.table} WHERE ${item.spec.key.map((k) => k + '=?').join(' AND ')}`,
          ).run(...(item.spec.key.map((k) => row[k]) as never[]))
        }
        for (const item of upserts) {
          const { text, before } = item
          const spec: ImportTable = { ...item.spec, schema }
          const { table, row } = parseRowFile(text)
          if (table !== item.spec.table) throw Error('同步副本中的记录位置无效')
          const current = currentRow(db, spec, row)
          if (current) {
            const now = serializeRow(item.spec, current)
            if (now === text) continue
            if (before && now !== before)
              throw Error('同步期间这台电脑改了同一条公司记录，请继续同步')
          }
          for (const [column, target] of Object.entries(item.spec.refs ?? {})) {
            const mapped = alias.get(target)?.get(String(row[column]))
            if (mapped) row[column] = mapped
          }
          if (upsert(db, spec, row, alias) && item.spec.table === 'documents') documents.push(row)
        }
        if (dbName === 'company') db.exec('UPDATE main.settings SET revision=revision+1 WHERE id=1')
        const violations = db.prepare(`PRAGMA ${schema}.foreign_key_check`).all() as Row[]
        if (violations.length) throw Error(`公司记录引用不完整（${String(violations[0].table)}）`)
      }
      for (const row of documents) await restoreOriginal(row, restored)
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* already rolled back */
      }
      for (const file of restored) await rm(file, { force: true })
      if (error instanceof GitBackupError || error instanceof SyncDataError) throw error
      throw new SyncDataError(
        '公司记录无法读入，本机数据保持原样：' +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      )
    } finally {
      db.close()
    }
    databases.changed?.()
    return companyId
  }

  function currentRow(db: DatabaseSync, spec: ImportTable, row: Row): Row | undefined {
    return db
      .prepare(
        `SELECT * FROM ${spec.schema}.${spec.table} WHERE ${spec.key.map((k) => k + '=?').join(' AND ')}`,
      )
      .get(...(spec.key.map((k) => row[k]) as never[])) as Row | undefined
  }

  /** Returns true when the incoming row was written (not merged into an existing duplicate). */
  function upsert(
    db: DatabaseSync,
    spec: ImportTable,
    row: Row,
    alias: Map<string, Map<string, string>>,
  ): boolean {
    const columns = tableColumns(db, spec)
    const unknown = Object.keys(row).filter((c) => !columns.has(c))
    if (unknown.length) throw Error('公司记录来自更新版本的 Studio，请先更新 Studio')
    if (spec.natural && row[spec.natural] !== undefined) {
      const other = db
        .prepare(`SELECT * FROM ${spec.schema}.${spec.table} WHERE ${spec.natural}=? AND id<>?`)
        .get(row[spec.natural] as never, row.id as never) as Row | undefined
      if (other) {
        // The same transaction, original or ledger project created on both computers: keep the
        // one with more edits (then the smaller id) so both computers converge on the same row.
        const incomingWins =
          Number(row.version ?? 0) > Number(other.version ?? 0) ||
          (Number(row.version ?? 0) === Number(other.version ?? 0) &&
            String(row.id) < String(other.id))
        const [winner, loser] = incomingWins
          ? [String(row.id), String(other.id)]
          : [String(other.id), String(row.id)]
        const key = `${spec.db}.${spec.table}`
        alias.set(key, (alias.get(key) ?? new Map()).set(loser, winner))
        if (incomingWins) {
          // Foreign keys are deferred, so children can point at the winner before it exists.
          repoint(db, spec, loser, winner)
          db.prepare(`DELETE FROM ${spec.schema}.${spec.table} WHERE id=?`).run(loser)
          insertOrUpdate(db, spec, row)
          return true
        }
        repoint(db, spec, loser, winner)
        db.prepare(`DELETE FROM ${spec.schema}.${spec.table} WHERE id=?`).run(loser)
        return false
      }
    }
    insertOrUpdate(db, spec, row)
    return true
  }

  function insertOrUpdate(db: DatabaseSync, spec: ImportTable, row: Row) {
    const cols = Object.keys(row)
    const update = cols.filter((c) => !spec.key.includes(c))
    db.prepare(
      `INSERT INTO ${spec.schema}.${spec.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})` +
        ` ON CONFLICT(${spec.key.join(',')}) DO ` +
        (update.length
          ? `UPDATE SET ${update.map((c) => `${c}=excluded.${c}`).join(',')}`
          : 'NOTHING'),
    ).run(...(cols.map((c) => row[c]) as never[]))
  }

  /** Children of a merged duplicate move to the kept row. */
  function repoint(db: DatabaseSync, spec: ImportTable, loser: string, winner: string) {
    const target = `${spec.db}.${spec.table}`
    for (const child of COMPANY_TABLES.filter((t) => t.db === spec.db))
      for (const [column, ref] of Object.entries(child.refs ?? {}))
        if (ref === target) {
          db.prepare(
            `UPDATE OR IGNORE ${spec.schema}.${child.table} SET ${column}=? WHERE ${column}=?`,
          ).run(winner, loser)
          db.prepare(`DELETE FROM ${spec.schema}.${child.table} WHERE ${column}=?`).run(loser)
        }
  }

  async function restoreOriginal(row: Row, restored: string[]) {
    const stored = String(row.stored_name)
    if (!/^[A-Za-z0-9_.-]{1,120}$/.test(stored) || stored.startsWith('.'))
      throw Error('流水原件名称无效')
    const target = join(databases.accounts.documents, stored)
    if (existsSync(target)) return
    const hash = String(row.hash)
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('流水原件校验值无效')
    const source = join(root, COMPANY_COPY_DIR, 'originals', hash)
    if (!existsSync(source)) throw Error('另一台电脑的流水原件尚未同步完成')
    const bytes = await readFile(source)
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error('流水原件已损坏')
    await mkdir(databases.accounts.documents, { recursive: true })
    const handle = await open(target, 'wx')
    restored.push(target)
    try {
      await handle.writeFile(bytes)
    } finally {
      await handle.close()
    }
  }

  /** Writes every row of every existing database and removes files for rows that are gone. */
  async function exportAll(companyId: string, prepare: ReturnType<typeof preparation>) {
    const dir = join(root, COMPANY_COPY_DIR)
    const rows = new Map<TableSpec, Row[]>()
    // Capture a consistent set of related rows before asynchronous copy writes. Do not
    // hold a SQLite lock across filesystem awaits or publish a partial schema on error.
    for (const dbName of ['company', 'accounts'] as const) {
      if (!exists(dbName)) continue
      await prepare(dbName)
      const db = openDb(databases[dbName].path)
      try {
        db.exec('BEGIN IMMEDIATE')
        for (const spec of COMPANY_TABLES.filter((t) => t.db === dbName))
          rows.set(spec, db.prepare(`SELECT * FROM ${spec.table}`).all() as Row[])
        db.exec('COMMIT')
      } finally {
        db.close()
      }
    }
    if (!rows.size) return
    await mkdir(dir, { recursive: true })
    const manifestPath = join(dir, 'manifest.json')
    const manifest = JSON.stringify({ format: COMPANY_COPY_FORMAT, companyId }) + '\n'
    if ((await readFile(manifestPath, 'utf8').catch(() => '')) !== manifest)
      await writeFile(manifestPath, manifest)
    const originals = new Set<string>()
    for (const [spec, records] of rows) {
      const dbName = spec.db
      const tableDir = join(root, COMPANY_COPY_DIR, 'records', dbName, spec.table)
      const exportedHere = new Set<string>()
      for (const row of records) {
        const rel = rowFile(spec, row)
        exportedHere.add(rel)
        const file = join(root, rel)
        const text = serializeRow(spec, row)
        if ((await readFile(file, 'utf8').catch(() => '')) !== text) {
          await mkdir(dirname(file), { recursive: true })
          await writeFile(file, text)
        }
        if (spec.table === 'documents') {
          const hash = String(row.hash)
          originals.add(hash)
          const copy = join(dir, 'originals', hash)
          const source = join(databases.accounts.documents, String(row.stored_name))
          if (/^[0-9a-f]{64}$/.test(hash) && !existsSync(copy) && existsSync(source)) {
            await mkdir(dirname(copy), { recursive: true })
            await copyFile(source, copy)
          }
        }
      }
      for (const name of await readdir(tableDir).catch(() => [] as string[])) {
        const rel = `${COMPANY_COPY_DIR}/records/${dbName}/${spec.table}/${name}`
        if (!exportedHere.has(rel)) await rm(join(root, rel), { force: true })
      }
    }
    if ([...rows.keys()].some((spec) => spec.db === 'accounts'))
      for (const name of await readdir(join(dir, 'originals')).catch(() => [] as string[]))
        if (!originals.has(name)) await rm(join(dir, 'originals', name), { force: true })
  }

  return {
    beforeCommit(git: ScopedGit) {
      return asCompanyData(async () => {
        const prepare = preparation()
        const state = await readState(root)
        const tree = await copyTree(git, 'HEAD')
        // Anything committed that the databases have not seen yet (a download, or a read-in that
        // failed last round) is read in before the export, so the export never undoes it.
        const incoming =
          tree && tree !== state.importedTree
            ? await readIn(git, state.importedTree || EMPTY_TREE, tree, prepare)
            : undefined
        if (!tree && !exists('company') && !exists('accounts')) return
        const manifestText = await readFile(
          join(root, COMPANY_COPY_DIR, 'manifest.json'),
          'utf8',
        ).catch(() => '')
        const fromCopy = manifestText
          ? (JSON.parse(manifestText) as { companyId?: string }).companyId
          : undefined
        const companyId = state.companyId ?? incoming ?? fromCopy ?? randomUUID()
        await exportAll(companyId, prepare)
        await writeState(root, { ...state, companyId, importedTree: tree || undefined })
      })
    },
    afterUpdate(git: ScopedGit, previousHead: string, head: string) {
      return asCompanyData(async () => {
        const state = await readState(root)
        const before = previousHead ? await copyTree(git, previousHead) : ''
        const after = await copyTree(git, head)
        if (!after && !state.importedTree) return
        const companyId =
          after && after !== before
            ? await readIn(git, before || EMPTY_TREE, after, preparation())
            : state.companyId
        await writeState(root, { ...state, companyId, importedTree: after || undefined })
      })
    },
  }
}

/** Row counts per kind for the preview; read-only, missing databases count as empty. */
export function countCompanyRows(
  databases: Record<DbName, { path: string }>,
  workspaceId?: string,
) {
  const counts: Array<{ label: string; count: number }> = []
  for (const dbName of ['company', 'accounts'] as const) {
    if (!existsSync(databases[dbName].path)) continue
    if (realpathSync(databases[dbName].path) !== databases[dbName].path)
      throw Error('公司资料路径不能是符号链接')
    const db = new DatabaseSync(databases[dbName].path, { readOnly: true })
    try {
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (dbName === 'company') {
        if (!SUPPORTED_VERSIONS.has(version)) throw Error('公司数据版本不支持')
        if (
          workspaceId &&
          db.prepare('SELECT workspace_id FROM settings WHERE id=1').get()?.workspace_id !==
            workspaceId
        )
          throw Error('公司数据与工作空间身份不一致')
      } else if (version !== ACCOUNTS_VERSION) throw Error('账目数据库版本不支持')
      for (const spec of COMPANY_TABLES.filter((t) => t.db === dbName)) {
        if (
          ['settings', 'record_documents', 'import_batches', 'resource_links'].includes(spec.table)
        ) {
          db.prepare(`SELECT 1 FROM ${spec.table} LIMIT 0`).get()
          continue
        }
        if (spec.since && version < spec.since) {
          counts.push({ label: spec.label, count: 0 })
          continue
        }
        const row = db.prepare(`SELECT COUNT(*) AS n FROM ${spec.table}`).get() as Row
        counts.push({ label: spec.label, count: Number(row.n) })
      }
    } finally {
      db.close()
    }
  }
  return counts
}
