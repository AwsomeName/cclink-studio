import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CompanyAccountsService } from '../company-accounts/company-accounts-service'
import { CompanyWorkspaceService, type CompanyWorkspaceTarget } from './company-workspace-service'

let root: string
let a: CompanyWorkspaceTarget
let b: CompanyWorkspaceTarget
let service: CompanyWorkspaceService
let accounts: CompanyAccountsService
const month = '2026-09'
const changes: Array<{ id: string; revision: number }> = []
const scope = () => ({ workspaceRef: { kind: 'local' as const, path: a.workspacePath }, month })
const create = (name = 'AR 眼镜一代', ledgerProjectId: string | null = null) => ({
  ...scope(),
  name,
  goal: '完成试戴记录',
  deliverable: '真实记录可查看',
  dueDate: null,
  ledgerProjectId,
})
const sources = () => ({
  finance: (target: CompanyWorkspaceTarget, period: string) =>
    accounts.getSnapshotForWorkspace(target.workspacePath, period),
  conversations: async (target: CompanyWorkspaceTarget) =>
    target.workspaceId === a.workspaceId ? [{ id: 'conversation-a', title: '眼镜定位讨论' }] : [],
  publications: (target: CompanyWorkspaceTarget) =>
    target.workspaceId === a.workspaceId
      ? [{ id: 'publication-a', title: '产品介绍', status: 'result-unknown' }]
      : [],
  changed: (id: string, revision: number) => {
    changes.push({ id, revision })
  },
})
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'company-workspace-test-')))
  await mkdir(join(root, 'a'))
  await mkdir(join(root, 'b'))
  a = { workspaceId: 'workspace-a', workspacePath: join(root, 'a') }
  b = { workspaceId: 'workspace-b', workspacePath: join(root, 'b') }
  accounts = new CompanyAccountsService(() => a.workspacePath)
  service = new CompanyWorkspaceService(sources())
  changes.length = 0
})
afterEach(async () => {
  await service.dispose()
  await rm(root, { recursive: true, force: true })
})
async function enable(target = a): Promise<void> {
  await service.configure(target, {
    ...scope(),
    workspaceRef: { kind: 'local', path: target.workspacePath },
    enabled: true,
    name: '示例公司',
  })
}

describe('company workspace first loop', () => {
  it('binds without re-entering workspace state until the company is opened', async () => {
    let reads = 0
    await service.dispose()
    service = new CompanyWorkspaceService({
      ...sources(),
      conversations: async () => {
        reads++
        return []
      },
    })
    await service.enableForBinding(a, '新公司')
    expect(reads).toBe(0)
    expect(await service.getSnapshot(a, month)).toMatchObject({ enabled: true, name: '新公司' })
    expect(reads).toBe(1)
  })

  it('enables only the necessary tables and restores independently across workspaces', async () => {
    expect((await service.getSnapshot(a, month)).enabled).toBe(false)
    await enable()
    const first = await service.createBusiness(a, create())
    expect(first.projects).toHaveLength(1)
    expect((await service.getSnapshot(b, month)).projects).toHaveLength(0)
    const db = new DatabaseSync(
      join(a.workspacePath, '.cclink-studio/company-workspace/company.sqlite'),
    )
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all()
        .map((row) => row.name),
    ).toEqual([
      'business_projects',
      'customer_cases',
      'decisions',
      'pinned_dashboards',
      'resource_links',
      'settings',
    ])
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 4 })
    db.close()
    await service.dispose()
    service = new CompanyWorkspaceService(sources())
    expect((await service.getSnapshot(a, month)).projects[0].id).toBe(first.projects[0].id)
    await service.configure(a, { ...scope(), name: '示例公司', enabled: false })
    expect((await service.getSnapshot(a, month)).projects).toHaveLength(1)
    await expect(service.createBusiness(a, create('关闭后不能写'))).rejects.toMatchObject({
      code: 'NOT_ENABLED',
    })
  })
  it('binds the actual ledger once, rejects stale edits, and never copies financial records', async () => {
    accounts.initialize(month)
    const project = accounts.createProject('眼镜研发')
    const csv = join(a.workspacePath, '流水.csv')
    await writeFile(
      csv,
      '日期,收支,金额,账户,交易对方,用途,交易号\n2026-09-01,支出,180,银行卡,测试服务商,测试服务,order1\n',
    )
    accounts.importFiles({ month, filePaths: [csv] })
    let ledger = accounts.getSnapshot(month)
    const record = ledger.records[0]
    ledger = accounts.updateRecord({
      recordId: record.id,
      expectedVersion: record.version,
      date: record.date,
      recordType: record.recordType,
      direction: record.direction,
      amountMinor: record.amountMinor,
      currency: record.currency,
      account: record.account,
      counterparty: record.counterparty,
      purpose: record.purpose,
      category: '研发服务',
      projectId: project.id,
      documentIds: [],
    })
    accounts.confirmRecord(record.id, ledger.records[0].version)
    await enable()
    const first = await service.createBusiness(a, create('眼镜一代', project.id))
    expect(first.finance.summary?.projectSpending[0].spentMinor).toBe(18000)
    await expect(service.createBusiness(a, create('另一业务', project.id))).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    const original = first.projects[0]
    await service.updateBusiness(a, {
      ...create('新名称', project.id),
      businessId: original.id,
      expectedVersion: original.version,
      archived: false,
    })
    await expect(
      service.updateBusiness(a, {
        ...create('旧表单', project.id),
        businessId: original.id,
        expectedVersion: original.version,
        archived: false,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(accounts.getSnapshot(month).records).toHaveLength(1)
    expect((await service.getSnapshot(b, month)).finance.state).toBe('not-initialized')
  })
  it('keeps original file, conversation and publishing refs and detects missing or changed materials', async () => {
    await enable()
    let snapshot = await service.createBusiness(a, create())
    const businessId = snapshot.projects[0].id
    const file = join(a.workspacePath, '规格.md')
    await writeFile(file, '# 产品规格')
    const input = { ...scope(), businessId }
    snapshot = await service.linkResource(a, { ...input, kind: 'file', target: file })
    expect(snapshot.links[0]).toMatchObject({ target: '规格.md', availability: 'available' })
    await writeFile(file, '# 新版产品规格\n更新内容')
    expect((await service.getSnapshot(a, month)).links[0].availability).toBe('changed')
    await service.linkResource(a, { ...input, kind: 'conversation', target: 'conversation-a' })
    snapshot = await service.linkResource(a, {
      ...input,
      kind: 'publishing',
      target: 'publication-a',
    })
    expect(snapshot.publications[0].status).toBe('result-unknown')
    await rm(file)
    snapshot = await service.getSnapshot(a, month)
    expect(snapshot.links.find((item) => item.kind === 'file')?.availability).toBe('missing')
    await service.unlinkResource(a, { ...input, linkId: snapshot.links[0].id })
    expect((await service.getSnapshot(a, month)).links).toHaveLength(2)
  })
  it('rejects outside files, internal data, symbolic links and cross-company records', async () => {
    await enable()
    await enable(b)
    const snapshot = await service.createBusiness(a, create())
    const input = { ...scope(), businessId: snapshot.projects[0].id, kind: 'file' as const }
    const outside = join(b.workspacePath, '别的公司.md')
    await writeFile(outside, '# B')
    await expect(service.linkResource(a, { ...input, target: outside })).rejects.toMatchObject({
      code: 'WORKSPACE_DENIED',
    })
    const alias = join(a.workspacePath, '外部链接.md')
    await symlink(outside, alias)
    await expect(service.linkResource(a, { ...input, target: alias })).rejects.toMatchObject({
      code: 'WORKSPACE_DENIED',
    })
    await expect(
      service.linkResource(a, {
        ...input,
        target: join(a.workspacePath, '.cclink-studio/company-workspace/company.sqlite'),
      }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_DENIED' })
    await expect(
      service.updateBusiness(b, {
        ...create('跨公司'),
        businessId: input.businessId,
        expectedVersion: 1,
        archived: false,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      service.linkResource(b, { ...input, kind: 'conversation', target: 'conversation-a' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
  it('preserves corrupted data and isolates unavailable optional sources', async () => {
    await enable()
    const path = join(a.workspacePath, '.cclink-studio/company-workspace/company.sqlite')
    await writeFile(path, 'corrupted database')
    await expect(
      service.configure(a, { ...scope(), enabled: true, name: '不能覆盖' }),
    ).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('corrupted database')
    expect((await service.getSnapshot(b, month)).enabled).toBe(false)
    await service.dispose()
    service = new CompanyWorkspaceService({
      ...sources(),
      finance: () => null,
      publications: () => null,
      conversations: async () => {
        throw new Error('offline')
      },
    })
    const snapshot = await service.getSnapshot(b, month)
    expect(snapshot.finance.state).toBe('unavailable')
    expect(snapshot.sourceIssues.publications).toBeTruthy()
    expect(snapshot.sourceIssues.conversations).toBeTruthy()
  })
  it('records customer cases locally and tracks how long each one has waited on the user', async () => {
    await enable()
    const business = (await service.createBusiness(a, create())).projects[0]
    const caseInput = {
      ...scope(),
      kind: 'after-sales' as const,
      customer: '周先生',
      channel: '网店',
      summary: '镜腿松动',
      orderRef: 'XH-1108',
      nextStep: '寄回换件',
      businessId: business.id,
    }
    const created = await service.createCase(a, caseInput)
    const first = created.cases[0]
    expect(first).toMatchObject({ status: 'waiting-me', version: 1, businessId: business.id })
    expect(first.waitingSince).toBe(first.createdAt)
    expect((await service.getSnapshot(b, month)).cases).toHaveLength(0)
    const edited = await service.updateCase(a, {
      ...caseInput,
      caseId: first.id,
      expectedVersion: 1,
      status: 'waiting-me',
      nextStep: '确认地址后寄回换件',
    })
    expect(edited.cases[0].waitingSince).toBe(first.waitingSince)
    const replied = await service.updateCase(a, {
      ...caseInput,
      caseId: first.id,
      expectedVersion: 2,
      status: 'waiting-customer',
    })
    expect(replied.cases[0]).toMatchObject({ waitingSince: null, resolvedAt: null })
    const resolved = await service.updateCase(a, {
      ...caseInput,
      caseId: first.id,
      expectedVersion: 3,
      status: 'resolved',
    })
    expect(resolved.cases[0].resolvedAt).not.toBeNull()
    await expect(
      service.updateCase(a, {
        ...caseInput,
        caseId: first.id,
        expectedVersion: 3,
        status: 'waiting-me',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      service.createCase(a, { ...caseInput, businessId: 'missing-business' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      service.createCase(b, {
        ...caseInput,
        workspaceRef: { kind: 'local', path: b.workspacePath },
        businessId: null,
      }),
    ).rejects.toMatchObject({ code: 'NOT_ENABLED' })
  })
  it('reads v1 company data without cases and upgrades it on the next write', async () => {
    await enable()
    await service.createBusiness(a, create())
    const path = join(a.workspacePath, '.cclink-studio/company-workspace/company.sqlite')
    const db = new DatabaseSync(path)
    db.exec(
      'DROP TABLE customer_cases; DROP TABLE decisions; DROP TABLE pinned_dashboards; PRAGMA user_version=1;',
    )
    db.close()
    await expect(CompanyWorkspaceService.describeExisting(a)).resolves.toMatchObject({
      enabled: true,
    })
    const before = await service.getSnapshot(a, month)
    expect(before.projects).toHaveLength(1)
    expect(before.cases).toEqual([])
    const after = await service.createCase(a, {
      ...scope(),
      kind: 'lead',
      customer: '王经理',
      channel: '企业邮箱',
      summary: '询价 50 副',
      orderRef: '',
      nextStep: '',
      businessId: null,
    })
    expect(after.projects).toHaveLength(1)
    expect(after.cases).toHaveLength(1)
    const check = new DatabaseSync(path, { readOnly: true })
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 4 })
    check.close()
  })
  it('reads v2 data without decisions and adds the table on the next write', async () => {
    await enable()
    const path = join(a.workspacePath, '.cclink-studio/company-workspace/company.sqlite')
    const db = new DatabaseSync(path)
    db.exec('DROP TABLE decisions; DROP TABLE pinned_dashboards; PRAGMA user_version=2;')
    db.close()
    expect((await service.getSnapshot(a, month)).decisions).toEqual([])
    const after = await service.createDecision(a, { ...scope(), ...decisionInput })
    expect(after.decisions).toHaveLength(1)
    const check = new DatabaseSync(path, { readOnly: true })
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 4 })
    check.close()
  })
  it('records a decision through Owner runs and adopts it without touching other data', async () => {
    await enable()
    await service.createBusiness(a, create())
    const created = await service.createDecision(a, { ...scope(), ...decisionInput })
    const decision = created.decisions[0]!
    expect(decision).toMatchObject({
      status: 'thinking',
      conversationId: 'company-decision-' + decisionInput.decisionId,
      scopes: ['accounts', 'sales'],
    })
    await expect(service.createDecision(a, { ...scope(), ...decisionInput })).rejects.toMatchObject(
      { code: 'CONFLICT' },
    )
    const update = (change: Record<string, unknown>) =>
      service.updateDecision(a, {
        ...scope(),
        decisionId: decisionInput.decisionId,
        change: change as never,
      })
    let snapshot = await update({ action: 'dispatch', expectedVersion: 1, attempt: 't1' })
    snapshot = await update({ action: 'run', attempt: 't1', runId: 'run-1' })
    await expect(update({ action: 'run', attempt: 'stale', runId: 'x' })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    snapshot = await update({
      action: 'result',
      attempt: 't1',
      reply: {
        ticket: 't1',
        draft: {
          summary: '先卖个人用户',
          recommendedOptionId: 'a',
          options: [
            { id: 'a', title: '个人', audience: '通勤', price: '¥1,299', pros: '快', cons: '累' },
            { id: 'b', title: '团队', audience: '工作室', price: '¥1,499', pros: '大', cons: '慢' },
          ],
          evidence: [{ text: '12 位意向客户', source: 'sales', kind: 'fact' }],
          numbers: [],
          rethinkWhen: ['成本超过 ¥800'],
        },
      },
    })
    const decided = snapshot.decisions[0]!
    expect(decided.status).toBe('decide')
    const before = { projects: snapshot.projects, cases: snapshot.cases, links: snapshot.links }
    snapshot = await update({
      action: 'adopt',
      expectedVersion: decided.version,
      optionId: 'a',
      text: '先卖个人，1299',
    })
    expect(snapshot.decisions[0]).toMatchObject({
      status: 'adopted',
      decisionText: '先卖个人，1299',
    })
    expect({ projects: snapshot.projects, cases: snapshot.cases, links: snapshot.links }).toEqual(
      before,
    )
    await expect(
      update({ action: 'adopt', expectedVersion: decided.version, optionId: 'a', text: 'x' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      service.updateDecision(b, {
        ...scope(),
        workspaceRef: { kind: 'local', path: b.workspacePath },
        decisionId: decisionInput.decisionId,
        change: { action: 'defer', expectedVersion: 1 },
      }),
    ).rejects.toMatchObject({ code: 'NOT_ENABLED' })
  })
})
const decisionInput = {
  decisionId: '5d7c3b1e-8a4f-4c2e-9b6d-1f2e3a4b5c6d',
  question: '首批先卖给谁，怎么定价？',
  context: '首批 300 台',
  scopes: ['accounts' as const, 'sales' as const],
}

it('reads v3 without changes, upgrades on dashboard creation, and isolates the CRUD lifecycle', async () => {
  await enable()
  await enable(b)
  const first = await service.createBusiness(a, create())
  const path = join(a.workspacePath, '.cclink-studio/company-workspace/company.sqlite')
  const db = new DatabaseSync(path)
  db.exec('DROP TABLE pinned_dashboards; PRAGMA user_version=3;')
  db.close()
  const bytes = await readFile(path)
  expect(await service.listDashboards(a)).toEqual([])
  expect(await readFile(path)).toEqual(bytes)
  const fields = {
    name: '运营',
    primaryUrl: 'https://example.org',
    primaryLabel: '主站',
    fallbackUrl: 'https://example.net',
    fallbackLabel: '云端',
    webAccountId: 'acct',
    startHint: 'pnpm dev',
    pinned: true,
  }
  const saved = await service.saveDashboard(a, fields)
  expect(saved).toMatchObject(fields)
  expect(await service.probeDashboard(a, saved.id)).toBe('unchecked')
  expect(await service.listDashboards(b)).toEqual([])
  await expect(service.probeDashboard(b, saved.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await service.dispose()
  service = new CompanyWorkspaceService(sources())
  expect(await service.listDashboards(a)).toEqual([saved])
  const updated = await service.saveDashboard(
    a,
    { ...fields, pinned: false, startHint: undefined },
    saved.id,
  )
  expect(updated).toMatchObject({ id: saved.id, createdAt: saved.createdAt, pinned: false })
  expect(updated.startHint).toBeUndefined()
  await service.deleteDashboard(a, saved.id)
  expect(await service.listDashboards(a)).toEqual([])
  await expect(service.saveDashboard(a, fields, saved.id)).rejects.toMatchObject({
    code: 'NOT_FOUND',
  })
  expect((await service.getSnapshot(a, month)).projects).toEqual(first.projects)
  const check = new DatabaseSync(path, { readOnly: true })
  expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 4 })
  check.close()
})
