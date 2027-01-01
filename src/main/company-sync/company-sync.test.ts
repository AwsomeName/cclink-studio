import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
const state = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.home } }))
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { GitBackupError } from '../git-backup/git-backup-error'
import { GitExecutor } from '../git-backup/git-executor'
import { transferRepository } from '../git/git-transfer'
import { CompanyAccountsService } from '../company-accounts/company-accounts-service'
import {
  CompanyWorkspaceService,
  type CompanyWorkspaceTarget,
} from '../company-workspace/company-workspace-service'
import {
  companyDatabases,
  countCompanyRows,
  companySyncHooks,
  describeRecordConflict,
} from './company-sync'
import type { GitTransferInput } from '../../shared/git'

const exec = promisify(execFile)
const roots: string[] = []
const services: CompanyWorkspaceService[] = []
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const month = '2026-11'

/** One “Mac”: a company project with real services and the sync hooks wired like the app. */
function computer(path: string, workspaceId: string) {
  const target: CompanyWorkspaceTarget = { workspacePath: path, workspaceId }
  const accounts = new CompanyAccountsService(() => path)
  const company = new CompanyWorkspaceService({
    finance: () => null,
    conversations: async () => [],
    publications: () => null,
  })
  services.push(company)
  const ledger = join(path, '.cclink-studio', 'company-accounts')
  const databases = companyDatabases(path, target, {
    company: () => company,
    accounts: () => accounts,
  })
  const hooks = () => ({
    ...companySyncHooks(path, databases),
    describeRecordConflict,
  })
  const scope = { workspaceRef: { kind: 'local' as const, path }, month }
  const ledgerDb = () => new DatabaseSync(join(ledger, 'accounts.sqlite'))
  return {
    path,
    databases,
    dbPath: databases.company.path,
    target,
    company,
    accounts,
    scope,
    hooks,
    enable: () => company.configure(target, { ...scope, enabled: true, name: '蜗牛眼镜' }),
    cases: async () => (await company.getSnapshot(target, month)).cases,
    /** A statement line as the importer stores it (same bank line → same source_key). */
    addRecord(id: string, sourceKey: string, extra: Record<string, unknown> = {}) {
      const db = ledgerDb()
      const now = new Date().toISOString()
      db.prepare(
        `INSERT INTO records (id,date,month,record_type,direction,amount_minor,currency,account,
          counterparty,purpose,category,project_id,status,version,import_batch_id,source_key,
          suggestion_json,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,NULL,?,NULL,?,?)`,
      ).run(
        id,
        '2026-11-03',
        month,
        'expense',
        'expense',
        (extra.amount as number) ?? 18000,
        'CNY',
        '银行卡',
        '顺丰',
        '寄配件',
        '物流',
        (extra.status as string) ?? 'pending',
        (extra.version as number) ?? 1,
        sourceKey,
        now,
        now,
      )
      db.close()
    },
    records: () => {
      const db = ledgerDb()
      const rows = db.prepare('SELECT id, status, version FROM records ORDER BY id').all()
      db.close()
      return rows
    },
  }
}

async function setup() {
  state.home = await realpath(await mkdtemp(join(tmpdir(), 'company-sync-')))
  roots.push(state.home)
  const remote = join(state.home, 'remote.git')
  await exec('git', ['init', '--bare', '--initial-branch=main', remote])
  const pathA = join(state.home, 'a', '蜗牛眼镜')
  const pathB = join(state.home, 'b', '蜗牛眼镜')
  await mkdir(join(pathA, '.cclink-studio'), { recursive: true })
  await mkdir(pathB, { recursive: true })
  await writeFile(
    join(pathA, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: '蜗牛眼镜', type: 'company' }),
  )
  const A = computer(pathA, 'project-a')
  const B = computer(pathB, 'project-b')
  const runner = new GitExecutor({ isolatedConfig: true })
  const sync = (mac: ReturnType<typeof computer>, extra: Partial<GitTransferInput> = {}) =>
    transferRepository(
      { action: 'project-sync', workspacePath: mac.path, url: remote, ...extra },
      { runner, project: mac.hooks() },
    )
  const download = async () => {
    await transferRepository({ action: 'clone', url: remote, destination: pathB }, { runner })
  }
  return { A, B, sync, download }
}

const caseInput = {
  kind: 'after-sales' as const,
  customer: '周先生',
  channel: '网店',
  summary: '镜腿松动',
  orderRef: 'XH-1108',
  nextStep: '寄回换件',
  businessId: null,
}

async function localComputer() {
  state.home = await realpath(await mkdtemp(join(tmpdir(), 'company-sync-')))
  roots.push(state.home)
  return computer(state.home, 'project-a')
}

function changeSchema(path: string, sql: string) {
  const db = new DatabaseSync(path)
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}

function downgrade(path: string, version: 1 | 2) {
  changeSchema(
    path,
    (version === 1 ? 'DROP TABLE customer_cases;' : '') +
      `DROP TABLE decisions; DROP TABLE pinned_dashboards; PRAGMA user_version=${version};`,
  )
}

function versionOf(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare('PRAGMA user_version').get()?.user_version
  } finally {
    db.close()
  }
}

async function withBusiness() {
  const mac = await localComputer()
  await mac.enable()
  await mac.company.createBusiness(mac.target, {
    ...mac.scope,
    name: '眼镜一代',
    goal: '完成试戴',
    deliverable: '记录',
    dueDate: null,
    ledgerProjectId: null,
  })
  return mac
}

const noCopy = async () => ''

describe('company database preparation', () => {
  it('leaves an unused company project unbound until records arrive', async () => {
    const mac = await localComputer()
    await mac.hooks().beforeCommit(noCopy)
    expect(countCompanyRows(mac.databases)).toEqual([])
    expect(existsSync(join(mac.path, '.cclink-studio/company-sync.json'))).toBe(false)
  })

  it('keeps the company configuration during simultaneous first preparations', async () => {
    const mac = await localComputer()
    await Promise.all([
      mac.enable(),
      mac.databases.company.prepare(),
      mac.databases.company.prepare(),
    ])
    const db = new DatabaseSync(mac.dbPath, { readOnly: true })
    try {
      expect(db.prepare('SELECT name,enabled FROM settings').get()).toEqual({
        name: '蜗牛眼镜',
        enabled: 1,
      })
    } finally {
      db.close()
    }
  })

  it('does not export a partial snapshot when a writer holds a reserved lock', async () => {
    const mac = await withBusiness()
    const writer = new DatabaseSync(mac.dbPath)
    try {
      writer.exec('BEGIN IMMEDIATE')
      await expect(mac.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
        code: 'COMPANY_DATA_ERROR',
      })
      expect(existsSync(join(mac.path, '.cclink-studio/shared/company'))).toBe(false)
    } finally {
      writer.close()
    }
    await mac.hooks().beforeCommit(noCopy)
  }, 10000)

  it('upgrades V3 without losing decisions, then prepares V4 without writes', async () => {
    const mac = await localComputer()
    await mac.enable()
    const decisionId = '5d7c3b1e-8a4f-4c2e-9b6d-1f2e3a4b5c6d'
    await mac.company.createDecision(mac.target, {
      ...mac.scope,
      decisionId,
      question: '如何定价？',
      context: '首批',
      scopes: ['sales'],
    })
    changeSchema(mac.dbPath, 'DROP TABLE pinned_dashboards; PRAGMA user_version=3')
    expect(countCompanyRows(mac.databases)).toContainEqual({ label: '经营决策', count: 1 })
    expect(versionOf(mac.dbPath)).toBe(3)
    await mac.hooks().beforeCommit(noCopy)
    expect(versionOf(mac.dbPath)).toBe(4)
    expect(
      existsSync(
        join(
          mac.path,
          '.cclink-studio/shared/company/records/company/decisions',
          decisionId + '.json',
        ),
      ),
    ).toBe(true)
    const bytes = await readFile(mac.dbPath)
    await mac.hooks().beforeCommit(noCopy)
    expect(await readFile(mac.dbPath)).toEqual(bytes)
  })

  it('does not migrate a different workspace or partially apply a failing migration', async () => {
    const mac = await withBusiness()
    downgrade(mac.dbPath, 1)
    const other = computer(mac.path, 'other')
    expect(() => countCompanyRows(mac.databases, other.target.workspaceId)).toThrow('身份不一致')
    await expect(other.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
      code: 'COMPANY_DATA_ERROR',
      message: expect.stringContaining('身份不一致'),
    })
    expect(versionOf(mac.dbPath)).toBe(1)
    changeSchema(mac.dbPath, 'CREATE INDEX decisions ON settings(name)')
    const before = await readFile(mac.dbPath)
    await expect(mac.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
      code: 'COMPANY_DATA_ERROR',
    })
    expect(await readFile(mac.dbPath)).toEqual(before)
    changeSchema(mac.dbPath, 'DROP INDEX decisions')
    await mac.hooks().beforeCommit(noCopy)
    expect(versionOf(mac.dbPath)).toBe(4)
  })

  it.each(['company', 'accounts'] as const)(
    'rejects read-only %s even at its current version',
    async (kind) => {
      const mac = await localComputer()
      await mac.databases[kind].prepare()
      const file = mac.databases[kind].path
      const bytes = await readFile(file)
      await chmod(file, 0o444)
      try {
        expect(() => countCompanyRows(mac.databases)).not.toThrow()
        await expect(mac.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
          code: 'COMPANY_DATA_ERROR',
        })
        expect(await readFile(file)).toEqual(bytes)
        expect(existsSync(join(mac.path, '.cclink-studio/shared/company'))).toBe(false)
      } finally {
        await chmod(file, 0o600)
      }
    },
  )

  it.each(['company', 'accounts'] as const)(
    'refuses a future %s version in read-only preview',
    async (kind) => {
      const mac = await localComputer()
      await mac.databases[kind].prepare()
      changeSchema(mac.databases[kind].path, 'PRAGMA user_version=99')
      expect(() => countCompanyRows(mac.databases)).toThrow('版本')
      expect(versionOf(mac.databases[kind].path)).toBe(99)
    },
  )

  it('rolls back both databases after a late constraint failure, then retries once per database', async () => {
    const mac = await localComputer()
    await mac.enable()
    mac.accounts.initialize(month)
    const changed = vi.fn()
    const hooks = companySyncHooks(mac.path, { ...mac.databases, changed })
    const prepare = vi.spyOn(mac.databases.company, 'prepare')
    const ledger = vi.spyOn(mac.databases.accounts, 'prepare')
    const setting = 'records/accounts/settings/company_name.json'
    const business = 'records/company/business_projects/b.json'
    const row = {
      id: 'b',
      version: 1,
      name: 'demo',
      goal: '',
      deliverable: '',
      due_date: null,
      ledger_project_id: null,
      archived: 0,
      created_at: 'now',
      updated_at: 'now',
    }
    let fail = true
    const git = async (args: string[]) => {
      if (args[0] === 'rev-parse') return 'new'
      if (args[0] === 'diff-tree') return ['A', setting, 'A', business, ''].join('\0')
      if (args[1] === 'new:manifest.json') return JSON.stringify({ companyId: 'same', format: 1 })
      if (args[1] === 'new:' + setting)
        return JSON.stringify({ table: 'settings', row: { key: 'company_name', value: '新名称' } })
      if (args[1] === 'new:' + business)
        return JSON.stringify({
          table: 'business_projects',
          row: { ...row, name: fail ? null : row.name },
        })
      return ''
    }
    const name = () => {
      const db = new DatabaseSync(mac.databases.accounts.path, { readOnly: true })
      try {
        return db.prepare("SELECT value FROM settings WHERE key='company_name'").get()?.value
      } finally {
        db.close()
      }
    }
    await expect(hooks.afterUpdate(git, '', 'head')).rejects.toMatchObject({
      code: 'COMPANY_DATA_ERROR',
    })
    expect(name()).toBe('')
    expect(changed).not.toHaveBeenCalled()
    expect(existsSync(join(mac.path, '.cclink-studio/company-sync.json'))).toBe(false)
    fail = false
    prepare.mockClear()
    ledger.mockClear()
    await hooks.beforeCommit(git)
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(ledger).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(name()).toBe('新名称')
    expect((await mac.company.getSnapshot(mac.target, month)).projects[0].name).toBe('demo')
  })

  it('preserves Git exit 128 when the required incoming manifest cannot be read', async () => {
    const mac = await localComputer()
    await mac.enable()
    const error = new GitBackupError('GIT_COMMAND_FAILED', 'bad object', { exitCode: 128 })
    await expect(
      mac.hooks().afterUpdate(
        async ([command]) => {
          if (command === 'show') throw error
          return command === 'rev-parse' ? 'tree' : ''
        },
        '',
        'head',
      ),
    ).rejects.toBe(error)
  })

  it('upgrades V1 before exporting existing business projects', async () => {
    const mac = await withBusiness()
    downgrade(mac.dbPath, 1)
    await mac.hooks().beforeCommit(noCopy)
    expect(versionOf(mac.dbPath)).toBe(4)
    const { projects } = await mac.company.getSnapshot(mac.target, month)
    expect(projects).toMatchObject([{ name: '眼镜一代' }])
    expect(
      await readdir(
        join(mac.path, '.cclink-studio/shared/company/records/company/business_projects'),
      ),
    ).toEqual([projects[0].id + '.json'])
  })

  it('upgrades V2 and exports the existing customer case', async () => {
    const mac = await localComputer()
    await mac.enable()
    await mac.company.createCase(mac.target, { ...mac.scope, ...caseInput })
    downgrade(mac.dbPath, 2)
    await mac.hooks().beforeCommit(noCopy)
    expect(versionOf(mac.dbPath)).toBe(4)
    const cases = await mac.cases()
    expect(cases).toMatchObject([{ customer: caseInput.customer }])
    const copy = join(
      mac.path,
      '.cclink-studio/shared/company/records/company/customer_cases',
      cases[0].id + '.json',
    )
    expect(JSON.parse(await readFile(copy, 'utf8')).row.customer).toBe(caseInput.customer)
  })

  it('does not create a company database for accounts alone', async () => {
    const mac = await localComputer()
    mac.accounts.initialize(month)
    await mac.hooks().beforeCommit(noCopy)
    expect(existsSync(mac.dbPath)).toBe(false)
  })

  it('reports invalid SQLite as a company data error without changing the file', async () => {
    const mac = await localComputer()
    await mac.enable()
    const bytes = Buffer.from('invalid SQLite database')
    await writeFile(mac.dbPath, bytes)
    await expect(mac.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
      code: 'COMPANY_DATA_ERROR',
    })
    expect(await readFile(mac.dbPath)).toEqual(bytes)
  })

  it('refuses a future version without exporting or changing data', async () => {
    const mac = await withBusiness()
    changeSchema(mac.dbPath, 'PRAGMA user_version=99')
    const bytes = await readFile(mac.dbPath)
    await expect(mac.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
      code: 'COMPANY_DATA_ERROR',
      message: expect.stringContaining('公司数据版本不支持'),
    })
    expect(versionOf(mac.dbPath)).toBe(99)
    expect(await readFile(mac.dbPath)).toEqual(bytes)
    expect(existsSync(join(mac.path, '.cclink-studio/shared/company'))).toBe(false)
  })

  it('preserves Git failures', async () => {
    const mac = await localComputer()
    const error = new GitBackupError('NETWORK_ERROR', 'offline')
    await expect(
      mac.hooks().beforeCommit(async () => {
        throw error
      }),
    ).rejects.toBe(error)
  })

  it('counts V1 rows without upgrading or changing the database', async () => {
    const mac = await withBusiness()
    downgrade(mac.dbPath, 1)
    const hash = async () =>
      createHash('sha256')
        .update(await readFile(mac.dbPath))
        .digest('hex')
    const before = await hash()
    expect(countCompanyRows(mac.databases)).toEqual([
      { label: '业务项目', count: 1 },
      { label: '客户与售后', count: 0 },
      { label: '经营决策', count: 0 },
    ])
    expect(versionOf(mac.dbPath)).toBe(1)
    expect(await hash()).toBe(before)
  })

  it.each([
    [2, 'customer_cases'],
    [3, 'decisions'],
  ] as const)(
    'refuses a damaged V%i database instead of migrating a missing %s as empty',
    async (version, table) => {
      const mac = await localComputer()
      await mac.enable()
      changeSchema(
        mac.dbPath,
        `DROP TABLE ${table}; DROP TABLE pinned_dashboards; PRAGMA user_version=${version}`,
      )
      expect(() => countCompanyRows(mac.databases)).toThrow(table)
      await expect(mac.hooks().beforeCommit(noCopy)).rejects.toMatchObject({
        code: 'COMPANY_DATA_ERROR',
        message: expect.stringContaining(table),
      })
      expect(versionOf(mac.dbPath)).toBe(version)
      expect(existsSync(join(mac.path, '.cclink-studio/shared/company'))).toBe(false)
    },
  )

  it('does not hide missing tables in a V4 preview', async () => {
    const mac = await localComputer()
    await mac.enable()
    changeSchema(mac.dbPath, 'DROP TABLE customer_cases')
    expect(() => countCompanyRows(mac.databases)).toThrow('customer_cases')
  })
})

describe('company records in project sync (ADR 0026)', { timeout: 90_000 }, () => {
  it('upgrades V1 on the receiving computer before its first sync', async () => {
    const { A, B, sync, download } = await setup()
    await A.enable()
    await A.company.createCase(A.target, { ...A.scope, ...caseInput })
    await sync(A)
    await download()
    await B.enable()
    downgrade(B.dbPath, 1)
    await sync(B)
    expect(versionOf(B.dbPath)).toBe(4)
    expect(await B.cases()).toMatchObject([{ customer: caseInput.customer }])
  })

  it('a second computer reads in customer cases and statement lines after download', async () => {
    const { A, B, sync, download } = await setup()
    await A.enable()
    await A.company.createCase(A.target, { ...A.scope, ...caseInput })
    A.accounts.initialize(month)
    A.addRecord('rec-a', 'bank-line-1')
    await sync(A)
    await download()
    await sync(B)
    expect((await B.cases()).map((c) => c.customer)).toEqual(['周先生'])
    expect(B.records()).toEqual([{ id: 'rec-a', status: 'pending', version: 1 }])
    // The second computer's own edit comes back.
    const created = (await B.cases())[0]
    await B.enable()
    await B.company.updateCase(B.target, {
      ...B.scope,
      ...caseInput,
      caseId: created.id,
      expectedVersion: 1,
      status: 'resolved',
    })
    await sync(B)
    await sync(A)
    expect((await A.cases())[0].status).toBe('resolved')
  })

  it('pauses on a record changed on both computers and applies the chosen copy', async () => {
    const { A, B, sync, download } = await setup()
    await A.enable()
    const created = (await A.company.createCase(A.target, { ...A.scope, ...caseInput })).cases[0]
    await sync(A)
    await download()
    await sync(B)
    await B.enable()
    const update = (mac: typeof A, nextStep: string) =>
      mac.company.updateCase(mac.target, {
        ...mac.scope,
        ...caseInput,
        caseId: created.id,
        expectedVersion: 1,
        status: 'waiting-me',
        nextStep,
      })
    await update(B, '先退款')
    await sync(B)
    await update(A, '寄配件')

    const paused = await sync(A)
    const record = paused.conflictFiles?.find((c) => c.kind === 'record')
    expect(record?.label).toContain('客户与售后')
    expect(record?.fields).toEqual(
      expect.arrayContaining([{ name: 'next_step', local: '寄配件', remote: '先退款' }]),
    )
    // Nothing changes on this computer while the decision waits.
    expect((await A.cases())[0].nextStep).toBe('寄配件')

    await sync(A, {
      resolutions: { [record!.path]: 'remote' },
      expectedHead: paused.head,
      expectedTarget: paused.target,
    })
    expect((await A.cases())[0].nextStep).toBe('先退款')
    await sync(B)
    expect((await B.cases())[0].nextStep).toBe('先退款')
  })

  it('keeps one copy of a statement line imported on both computers', async () => {
    const { A, B, sync, download } = await setup()
    A.accounts.initialize(month)
    A.addRecord('rec-a', 'seed')
    await sync(A)
    await download()
    await sync(B)
    // Both import the same bank line; A also confirmed it.
    A.addRecord('rec-zz-a', 'bank-line-7', { status: 'confirmed', version: 2 })
    B.addRecord('rec-bb-b', 'bank-line-7')
    await sync(B)
    await sync(A)
    await sync(B)
    await sync(A)
    const expected = [
      { id: 'rec-a', status: 'pending', version: 1 },
      { id: 'rec-zz-a', status: 'confirmed', version: 2 },
    ]
    expect(A.records()).toEqual(expected)
    expect(B.records()).toEqual(expected)
  })

  it('leaves local records untouched when a read-in fails, and does not undo it later', async () => {
    const { A, B, sync, download } = await setup()
    A.accounts.initialize(month)
    A.addRecord('rec-a', 'seed')
    await sync(A)
    await download()
    await sync(B)
    // A newer Studio on B wrote a column this version does not know.
    const file = join(B.path, '.cclink-studio/shared/company/records/accounts/records/rec-a.json')
    const row = JSON.parse(await (await import('node:fs/promises')).readFile(file, 'utf8'))
    row.row.future_column = 1
    row.row.version = 9
    await writeFile(file, JSON.stringify(row) + '\n')
    await exec('git', [
      '-C',
      B.path,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-qam',
      'x',
    ])
    await exec('git', [
      '-C',
      B.path,
      'push',
      '-q',
      join(B.path, '..', '..', 'remote.git'),
      'HEAD:main',
    ])

    await expect(sync(A)).rejects.toMatchObject({
      code: 'COMPANY_DATA_ERROR',
      message: expect.stringContaining('公司记录无法读入，本机数据保持原样'),
    })
    expect(A.records()).toEqual([{ id: 'rec-a', status: 'pending', version: 1 }])
    // The next round retries the read-in first instead of exporting the old row over it.
    await expect(sync(A)).rejects.toThrow('请先更新 Studio')
    expect(A.records()).toEqual([{ id: 'rec-a', status: 'pending', version: 1 }])
    const copies = await readdir(
      join(A.path, '.cclink-studio/shared/company/records/accounts/records'),
    )
    expect(copies).toEqual(['rec-a.json'])
  })
})
