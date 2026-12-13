import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
  rename,
  symlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import {
  displayedPlanVersion,
  type AffairRecord,
  type HomeLocation,
  type WorkspaceHome,
} from '../../shared/owner/affair'
import { AffairDirectoryService, DeskRevisionNeedsPause } from './affair-directory'

const dirs: string[] = []
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'owner-directory-'))
  dirs.push(dir)
  const service = () => new AffairDirectoryService(join(dir, 'index'), async () => dir)
  const affair: AffairRecord = {
    id: randomUUID(),
    title: 'Ibex',
    goal: '寄存器入门卡',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  return { service, affair, dir }
}
async function confirmPlan(store: AffairDirectoryService, a: AffairRecord, repo: string) {
  a.research!.plan = { scope: 'RTL', output: '入门卡', repos: [repo] }
  a.research!.phase = 'ready'
  const proposal = await store.save(a, 1)
  const confirmed = await store.confirm(a.id, proposal.directory!.revision)
  Object.assign(a, confirmed)
  return confirmed.directory!.revision
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { force: true, recursive: true })))
})
it('stores evidence before delivery, preserves an edited file and finishes pending delivery after restart', async () => {
  const { service, affair } = await setup(),
    store = service()
  const first = await store.save(affair, 0),
    path = first.directory!.path
  expect((await readdir(path)).sort()).toEqual(
    ['.owner.json', '事务.md', '事务配置.md', '调度.md', '工作记录.md'].sort(),
  )
  const repo = 'a/b',
    url = 'https://github.com/a/b/blob/' + '1'.repeat(40) + '/rtl.sv'
  const revision = await confirmPlan(store, affair, repo)
  const r = affair.research!
  r.phase = 'reading'
  r.plan = { scope: 'RTL', output: '入门卡', repos: [repo] }
  r.docs = [
    { repo, path: 'rtl.sv', sha: 'a'.repeat(40), url, at: 1, text: 'q <= d;', startLine: 80 },
  ]
  r.decisions = [{ kind: 'more', reason: '需要源码核对', workerTicket: randomUUID() }]
  const second = await store.save(affair, revision)
  expect(await store.preview(affair.id, '调度.md')).toContain('尚未取得 A 的运行编号')
  expect(await readFile(join(path, '工作记录.md'), 'utf8')).toContain(
    '续用会话 A 补查：需要源码核对',
  )
  expect(await store.preview(affair.id, '资料/01-rtl.sv.md')).toContain('q <= d;')
  await expect(store.save(affair, 1)).rejects.toThrow('版本')
  await mkdir(join(path, '交付物'))
  const target = join(path, '交付物', '入门卡.md')
  await writeFile(target, '用户已有文件')
  r.phase = 'done'
  r.report = { conclusion: '# 入门卡', items: [{ repo, url, finding: '采样', quote: 'q <= d;' }] }
  const pending = await store.save(affair, second.directory!.revision)
  expect(pending.directory!.error).toContain('其他修改')
  expect(await readFile(target, 'utf8')).toBe('用户已有文件')
  const restarted = service()
  expect((await restarted.list()).items[0].directory!.error).toContain('其他修改')
  await rename(target, target + '.bak')
  const done = await restarted.retry(affair.id)
  expect(done.directory!.error).toBeUndefined()
  expect(await readFile(target, 'utf8')).toContain('#L80')
  expect(await restarted.retry(affair.id)).toEqual(done)
  const ownerId = randomUUID()
  const marker = join(path, '.owner.json')
  const delivered = JSON.parse(await readFile(marker, 'utf8'))
  delivered.record.ownerId = ownerId
  delivered.record.workspaceHome = { kind: 'local', path: '/archived' }
  const historical = JSON.stringify(delivered)
  await writeFile(marker, historical)
  const personal = new AffairDirectoryService(
    join(path, '..', '..', 'index'),
    async () => join(path, '..', '..'),
    undefined,
    async () => ({ kind: 'personal' }),
  )
  await personal.save({ ...first, id: randomUUID(), ownerId }, 0)
  expect((await restarted.migrateOwnerHomes([ownerId])).get(ownerId)).toEqual({ kind: 'personal' })
  expect(await readFile(marker, 'utf8')).toBe(historical)
})
it('keeps independent directory identities for equal titles and refuses unknown preview files', async () => {
  const { service, affair } = await setup(),
    store = service()
  const first = await store.save(affair, 0)
  const next = await store.save({ ...affair, id: randomUUID() }, 0)
  expect(first.directory!.path).not.toBe(next.directory!.path)
  await expect(store.preview(affair.id, '.owner.json')).rejects.toThrow('不属于')
})

it('recovers the exact final report when the destination journal was unreadable before saving', async () => {
  const { service, affair } = await setup()
  const first = await service().save(affair, 0)
  const folder = first.directory!.path
  const marker = join(folder, '.owner.json')
  const repo = 'lowRISC/ibex'
  const url = 'https://github.com/lowRISC/ibex/blob/' + '1'.repeat(40) + '/rtl/example.sv'
  const revision = await confirmPlan(service(), affair, repo)
  affair.research = {
    ...affair.research!,
    plan: affair.research!.plan,
    phase: 'done',
    docs: [
      {
        repo,
        url,
        at: 1,
        path: 'rtl/example.sv',
        sha: 'a'.repeat(40),
        startLine: 90,
        text: 'always_ff @(posedge clk)\n  q <= d;',
      },
    ],
    report: {
      conclusion: '# 入门卡\n\n示例寄存器',
      items: [{ repo, url, finding: '更新赋值', quote: 'q <= d;' }],
    },
  }
  await rename(marker, marker + '.bak')
  await mkdir(marker)
  const blocked = await service().save(affair, revision)
  expect(blocked.directory?.error).toBeTruthy()
  const restarted = service()
  expect((await restarted.list()).items[0].research).toEqual(blocked.research)
  expect((await restarted.retry(affair.id)).directory?.error).toBeTruthy()
  await rm(marker, { recursive: true })
  await rename(marker + '.bak', marker)
  const saved = await restarted.retry(affair.id)
  expect(saved.directory?.error).toBeUndefined()
  expect(saved.research).toEqual(affair.research)
  expect(await readFile(join(folder, saved.directory!.reportFile!), 'utf8')).toContain(
    '[本地证据](../' + encodeURI('资料/01-example.sv.md') + '#L91)',
  )
  expect(await service().retry(affair.id)).toEqual(saved)
})

it('binds approval to a persisted proposal and rejects worker activity or scope changes outside it', async () => {
  const { service, affair: a } = await setup(),
    store = service()
  const created = await store.save(a, 0)
  await expect(store.confirm(a.id, 1)).rejects.toThrow('没有等待确认')
  const r = a.research!
  r.phase = 'reading'
  await expect(store.save(a, 1)).rejects.toThrow('确认前')
  r.phase = 'ready'
  r.plan = { scope: '只查 RTL', output: '卡片', repos: ['lowRISC/ibex'] }
  await store.save(a, 1)
  await expect(store.confirm(a.id, 1)).rejects.toThrow('版本')
  await expect(store.save({ ...a, confirmed: true }, 2)).rejects.toThrow('先确认')
  const confirmed = await store.confirm(a.id, 2)
  await expect(store.confirm(a.id, 2)).rejects.toThrow('版本')
  expect(await store.preview(a.id, '事务配置.md')).toContain(created.directory!.path)
  r.plan.output = '擅自更改交付物'
  await expect(store.save({ ...a, confirmed: true }, 3)).rejects.toThrow('改写')
  confirmed.research!.decisions = [
    { kind: 'read', reason: '查源码', requests: [{ repo: 'outside/scope', terms: [] }] },
  ]
  await expect(store.save(confirmed, 3)).rejects.toThrow('超出')
})
it('only lists committed files for older affairs; explicitly backfills without changing the research or overwriting user files', async () => {
  const { service, affair: a } = await setup(),
    store = service()
  const folder = (await store.save(a, 0)).directory!.path
  const marker = join(folder, '.owner.json'),
    j = JSON.parse(await readFile(marker, 'utf8'))
  j.version = 1
  for (const name of ['事务配置.md', '调度.md']) {
    delete j.hashes[name]
    await rm(join(folder, name))
  }
  await writeFile(marker, JSON.stringify(j))
  await writeFile(join(folder, '调度.md'), '我的旧笔记')
  expect((await store.list()).items[0].directory!.files).not.toContain('调度.md')
  await expect(store.preview(a.id, '调度.md')).rejects.toThrow('不属于')
  const previousRevision = (await store.list()).items[0].directory!.revision
  const retry = await store.retry(a.id)
  expect(retry.directory!.revision).toBe(previousRevision)
  expect(retry.directory!.error).toBeUndefined()
  await expect(store.upgrade(a.id, previousRevision + 1)).rejects.toThrow('版本')
  const conflict = await store.upgrade(a.id, previousRevision)
  expect(conflict.directory!.error).toContain('其他修改')
  expect(await readFile(join(folder, '调度.md'), 'utf8')).toBe('我的旧笔记')
  await rename(join(folder, '调度.md'), join(folder, '个人笔记.md'))
  const saved = await service().retry(a.id)
  expect(saved.directory!.error).toBeUndefined()
  expect(saved.research).toEqual(a.research)
  expect(saved.directory!.files).toContain('调度.md')
  expect(await store.retry(a.id)).toEqual(saved)
})

it('replays a pre-upgrade confirmation intent while keeping ordinary writes behind the approval gate', async () => {
  const { service, affair: a } = await setup()
  const store = service()
  await store.save(a, 0)
  a.research!.phase = 'ready'
  a.research!.plan = { scope: 'RTL', output: '卡片', repos: ['lowRISC/ibex'] }
  const ready = await store.save(a, 1)
  const root = join(ready.directory!.path, '..', '..')
  a.confirmed = true
  a.research!.phase = 'checking'
  a.research!.chat.push({ who: '你', text: '确认目标和交付物，开始调研。' })
  await writeFile(
    join(root, 'index', a.id + '.pending.json'),
    JSON.stringify({ revision: 2, record: a }),
  )
  const restored = await service().retry(a.id)
  expect(restored.directory!.error).toBeUndefined()
  expect(restored.confirmed).toBe(true)
  expect(restored.research!.decisions).toBeUndefined()
  expect(await store.preview(a.id, '事务.md')).toContain('revision: 3')
  expect(await store.retry(a.id)).toEqual(restored)
})

it('finishes partially written v1 Markdown in its original format before upgrading', async () => {
  const { service, affair: a } = await setup()
  const store = service(),
    initial = await store.save(a, 0),
    folder = initial.directory!.path
  const marker = join(folder, '.owner.json'),
    journal = JSON.parse(await readFile(marker, 'utf8'))
  journal.version = 1
  journal.pending = true
  journal.record.goal = '旧版已经写了一半的交办'
  for (const name of ['调度.md', '事务配置.md']) {
    delete journal.hashes[name]
    await rm(join(folder, name))
  }
  const legacySummary =
    [
      '# Ibex',
      '## 目标',
      journal.record.goal,
      '## 待确认的约定',
      '等待 Owner 提出范围与交付物。',
      '## 最近一次记录的状态',
      '待交办 · 在右侧告诉 Owner 想调研什么',
      '[查看工作记录](工作记录.md)',
    ].join('\n\n') + '\n'
  await writeFile(join(folder, '事务.md'), legacySummary)
  await writeFile(marker, JSON.stringify(journal))
  const recovered = await service().retry(a.id)
  expect(recovered.directory!.error).toBeUndefined()
  expect(await store.preview(a.id, '事务.md')).toBe(legacySummary)
  expect(recovered.directory!.files).not.toContain('调度.md')
  const upgraded = await service().upgrade(a.id, recovered.directory!.revision)
  expect(upgraded.directory!.files).toContain('调度.md')
  expect(upgraded.research).toEqual(recovered.research)
})

it('writes local evidence with its hash and cites the local file line, not an absolute path', async () => {
  const { service, affair } = await setup(),
    store = service()
  const first = await store.save(affair, 0)
  const grant = '33333333-3333-4333-8333-333333333333'
  const key = 'folder:' + grant
  affair.research!.plan = {
    scope: '对比',
    output: '对比简报',
    repos: [],
    folders: [{ key, label: 'chip-notes' }],
  }
  affair.research!.phase = 'ready'
  const proposal = await store.save(affair, first.directory!.revision)
  expect(await store.preview(affair.id, '事务配置.md')).toContain('本地参考目录：chip-notes（只读')
  const confirmed = await store.confirm(affair.id, proposal.directory!.revision)
  Object.assign(affair, confirmed)
  const r = affair.research!
  const url = 'cclink-owner-source://' + grant + '/' + encodeURIComponent('笔记.md')
  r.docs = [
    {
      repo: key,
      path: '笔记.md',
      sha: 'c'.repeat(64),
      url,
      at: 1,
      text: '甲\n取指使用两级预取缓冲',
      startLine: 4,
    },
  ]
  r.phase = 'done'
  r.report = {
    conclusion: '# 对比简报',
    items: [{ repo: key, finding: '两级预取', quote: '取指使用两级预取缓冲' }],
  }
  const done = await store.save(affair, confirmed.directory!.revision)
  expect(done.directory!.error).toBeUndefined()
  const snapshot = await store.preview(affair.id, '资料/01-笔记.md.md')
  expect(snapshot).toContain('# 本地 chip-notes · 笔记.md')
  expect(snapshot).toContain('SHA-256 ' + 'c'.repeat(64))
  const report = await readFile(join(done.directory!.path, done.directory!.reportFile!), 'utf8')
  expect(report).toContain('本地 chip-notes/笔记.md 第 5 行')
  expect(report).not.toContain('cclink-owner-source://')
})

it('replaces a confirmed plan only through a confirmed revision and keeps the partial delivery', async () => {
  const { dir, affair } = await setup()
  const service = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => ({ kind: 'personal' }),
    )
  const store = service()
  affair.ownerId = randomUUID()
  await store.save(affair, 0)
  const repo = 'a/b',
    url = 'https://github.com/a/b/blob/' + '1'.repeat(40) + '/rtl.sv'
  let revision = await confirmPlan(store, affair, repo)
  const r = affair.research!
  r.docs = [
    { repo, path: 'rtl.sv', sha: 'a'.repeat(40), url, at: 1, text: 'q <= d;', startLine: 80 },
  ]
  r.phase = 'done'
  r.report = {
    conclusion: '# 入门卡',
    items: [{ repo, url, finding: '采样', quote: 'q <= d;' }],
    gaps: [{ text: '社区评价', why: '仓库里没有', required: true }],
  }
  r.block = {
    kind: 'sources',
    reason: '仓库查不到社区评价',
    outcomes: [],
    gaps: [{ text: '社区评价', why: '仓库里没有', required: true }],
    proposal: { repos: [], folders: [], web: true, why: '论坛和博客' },
    at: 2,
  }
  revision = (await store.save(affair, revision)).directory!.revision
  // An ordinary update can neither rewrite the plan nor forge the revision history.
  const forged = structuredClone(affair)
  forged.research!.plan = { ...r.plan!, web: { limit: 20 } }
  await expect(store.save(forged, revision)).rejects.toThrow('普通更新')
  forged.research!.plan = r.plan
  forged.research!.amendments = [{ at: 3, kind: 'sources', text: '伪造' }]
  await expect(store.save(forged, revision)).rejects.toThrow('修订记录')
  await expect(store.amend(affair.id, revision)).rejects.toThrow('没有等待确认')

  r.proposal = { kind: 'sources', plan: { ...r.plan!, web: { limit: 20 } }, why: '查论坛', at: 3 }
  revision = (await store.save(affair, revision)).directory!.revision
  expect(await store.preview(affair.id, '事务配置.md')).toContain('待确认的修订')
  const firstOffer = await store.read(affair.id)
  const firstVersion = displayedPlanVersion(firstOffer.directory!)
  firstOffer.research!.proposal!.why = '从补充来源核对'
  const replacement = await store.save(firstOffer, firstOffer.directory!.revision)
  await expect(store.amend(affair.id, firstVersion, false)).rejects.toThrow('方案已变化')
  await expect(store.amend(affair.id, firstVersion, true)).rejects.toThrow('方案已变化')
  await store.note(affair.id, '撤回前的回执')
  const withdrawn = await store.amend(
    affair.id,
    displayedPlanVersion(replacement.directory!),
    false,
  )
  expect(withdrawn.research!.log).toContain('撤回前的回执')
  expect(withdrawn.research!.proposal).toBeUndefined()
  withdrawn.research!.proposal = replacement.research!.proposal
  await store.save(withdrawn, withdrawn.directory!.revision)
  const offered = displayedPlanVersion((await store.read(affair.id)).directory!)
  await store.note(affair.id, '修订卡打开后到达的回执')
  const amended = await store.amend(affair.id, offered)
  expect(amended.research!.log).toContain('修订卡打开后到达的回执')
  const after = amended.research!
  expect(after.plan?.web).toEqual({ limit: 20 })
  expect(after.phase).toBe('checking')
  expect(after.report).toBeNull()
  expect(after.block).toBeUndefined()
  expect(after.proposal).toBeUndefined()
  expect(after.superseded?.gaps).toHaveLength(1)
  expect(after.amendments).toMatchObject([
    { kind: 'sources', text: '增加来源：公开网页 · 最多 20 次；只补：社区评价' },
  ])
  const config = await store.preview(affair.id, '事务配置.md')
  expect(config).toContain('已确认的约定 · v2')
  expect(config).toContain('- v2 · ')
  expect(await store.preview(affair.id, '交付物/入门卡（有缺口版）.md')).toContain(
    '## 未完成的约定结果\n\n- 社区评价（必需）：仓库里没有',
  )
  expect(await store.preview(affair.id, '工作记录.md')).toContain('你确认约定修订 v2')
  await expect(store.amend(affair.id, amended.directory!.revision)).rejects.toThrow()

  // The first delivery's file is still on disk under the same name; delivering again replaces
  // Studio's own copy instead of reporting it as someone else's edit.
  const report = join(amended.directory!.path, '交付物', '入门卡.md')
  expect(await readFile(report, 'utf8')).toContain('采样')
  Object.assign(affair, amended)
  affair.research!.phase = 'done'
  affair.research!.report = {
    conclusion: '# 入门卡',
    items: [{ repo, url, finding: '补齐社区评价后的采样', quote: 'q <= d;' }],
  }
  const redelivered = await store.save(affair, amended.directory!.revision)
  expect(redelivered.directory!.error).toBeUndefined()
  const receipts = redelivered.directory!.deliveries!
  expect(receipts).toMatchObject([
    { ownerId: affair.ownerId, gaps: 1, file: '交付物/入门卡（有缺口版）.md' },
    { ownerId: affair.ownerId, gaps: 0, file: '交付物/入门卡.md' },
  ])
  expect(receipts[1].at).toBeGreaterThan(receipts[0].at)
  expect((await store.note(affair.id, '已复核')).directory!.deliveries).toEqual(receipts)
  expect((await service().retry(affair.id)).directory!.deliveries).toEqual(receipts)
  expect(redelivered.directory!.reportFile).toBe('交付物/入门卡.md')
  expect(await readFile(report, 'utf8')).toContain('补齐社区评价后的采样')
})
it('keeps the home chosen at creation when later saves omit or change it (ADR 0042)', async () => {
  const { service, affair } = await setup(),
    store = service()
  const home = { kind: 'local' as const, path: '/work/site', label: 'site' }
  const created = await store.save({ ...affair, workspaceHome: home }, 0)
  expect(created.workspaceHome).toEqual(home)
  const omitted = await store.save({ ...affair, title: '改名' }, created.directory!.revision)
  expect(omitted.workspaceHome).toEqual(home)
  const moved = await store.save(
    { ...affair, workspaceHome: { kind: 'personal' } },
    omitted.directory!.revision,
  )
  expect(moved.workspaceHome).toEqual(home)
  const legacy = await store.save({ ...affair, id: randomUUID() }, 0)
  const stillLegacy = await store.save(
    { ...affair, id: legacy.id, workspaceHome: home },
    legacy.directory!.revision,
  )
  expect(stillLegacy.workspaceHome).toBeUndefined()
})
it('moves an affair home only through setHome, on the latest version, touching nothing else', async () => {
  const { affair, dir } = await setup()
  const homes = {
    normalize: async (h: WorkspaceHome): Promise<WorkspaceHome> =>
      h.kind === 'local' ? { ...h, projectId: 'p-' + h.path, label: 'L' } : h,
    locate: async (h: WorkspaceHome): Promise<HomeLocation> =>
      h.kind === 'local' && h.path === '/gone' ? { status: 'missing' } : { status: 'here' },
  }
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    undefined,
    homes,
  )
  const created = await store.save(
    { ...affair, workspaceHome: { kind: 'local', path: '/gone' } },
    0,
  )
  expect(created.workspaceHome).toEqual({
    kind: 'local',
    path: '/gone',
    projectId: 'p-/gone',
    label: 'L',
  })
  // A newer save landed meanwhile: moving still applies to the latest version.
  const newer = await store.save({ ...affair, title: '改名' }, created.directory!.revision)
  const moved = await store.setHome(affair.id, { kind: 'local', path: '/b' })
  expect(moved.workspaceHome).toMatchObject({ kind: 'local', path: '/b' })
  expect(moved.title).toBe('改名')
  expect(moved.updated).toBe(newer.updated)
  expect(moved.directory!.revision).toBe(newer.directory!.revision + 1)
  await expect(store.setHome(affair.id, { kind: 'personal' })).rejects.toThrow('只有原项目找不到')
  expect((await store.read(affair.id)).directory?.revision).toBe(moved.directory!.revision)
})
it('pins a slot per work type only through setAgentPin; a save never changes it', async () => {
  const { service, affair: a } = await setup()
  const store = service()
  const created = await store.save(a, 0)
  const pinned = await store.setAgentPin(a.id, 'research', 'local/codex')
  expect(pinned.agentPins).toEqual({ research: 'local/codex' })
  expect(pinned.directory!.revision).toBe(created.directory!.revision + 1)
  // A stale writer that drops or rewrites the pin cannot change it.
  const saved = await store.save(
    { ...pinned, agentPins: { coordinate: 'local/agy' }, title: '改名' },
    pinned.directory!.revision,
  )
  expect(saved.agentPins).toEqual({ research: 'local/codex' })
  expect(saved.title).toBe('改名')
  // Slots without Studio tools are refused (ADR 0043 §4).
  await expect(
    store.setAgentPin(a.id, 'coordinate', 'codexhost:mac-a/claude-code'),
  ).rejects.toThrow(/需要 Studio 工具/)
  const cleared = await store.setAgentPin(a.id, 'research', null)
  expect(cleared.agentPins).toBeUndefined()
  const again = await store.setAgentPin(a.id, 'research', null)
  expect(again.directory!.revision).toBe(cleared.directory!.revision)
})
it('recognises its own half-written file in the wording from before the Bot rename', async () => {
  const { service, affair: a } = await setup()
  const store = service(),
    initial = await store.save(a, 0),
    folder = initial.directory!.path
  const marker = join(folder, '.owner.json'),
    journal = JSON.parse(await readFile(marker, 'utf8'))
  const config = join(folder, '事务配置.md')
  const current = await readFile(config, 'utf8')
  expect(current).toContain('Bot')
  // An older Studio stopped after writing this file in its own wording; its hash was not saved.
  journal.pending = true
  journal.hashes['事务配置.md'] = 'older'
  await writeFile(config, current.replaceAll('Bot', 'Owner'))
  await writeFile(marker, JSON.stringify(journal))
  const recovered = await service().retry(a.id)
  expect(recovered.directory!.error).toBeUndefined()
  expect(await readFile(config, 'utf8')).toBe(current)
  // A real edit is still refused.
  journal.hashes['事务配置.md'] = 'older'
  await writeFile(config, current + '\n用户手改')
  await writeFile(marker, JSON.stringify(journal))
  expect((await service().retry(a.id)).directory!.error).toContain('文件已有其他修改')
})
it('reads one affair with its unsaved confirmation, as the list does', async () => {
  const { service, affair: a } = await setup()
  const store = service()
  let saved = await store.save(a, 0)
  saved.research!.plan = { scope: '范围', output: '简报', repos: ['lowRISC/ibex'] }
  saved.research!.phase = 'ready'
  saved = await store.save(saved, saved.directory!.revision)
  // The user edited the agreement file by hand; confirming cannot write it.
  await writeFile(join(saved.directory!.path, '事务配置.md'), '\n用户手改', { flag: 'a' })
  const confirmed = await store.confirm(a.id, saved.directory!.revision)
  expect(confirmed.directory!.error).toContain('文件已有其他修改')
  // Re-reading this one affair (what the renderer does on every change) keeps it 待保存.
  const read = await store.read(a.id)
  expect(read.confirmed).toBe(true)
  expect(read.directory!.error).toBeTruthy()
  expect((await store.list()).items[0].directory!.error).toBeTruthy()
  // In a fresh service too, which only finds the unsaved save on disk.
  expect((await service().read(a.id)).directory!.error).toBeTruthy()
})

it('restores only the pauses owned by the disabled profile after restart', async () => {
  const { affair, dir } = await setup()
  const open = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => ({ kind: 'personal' }),
    )
  const store = open()
  const owner = { id: randomUUID(), workspaceHome: { kind: 'personal' } as const }
  await store.save({ ...affair, ownerId: owner.id }, 0)
  const manual = await store.save({ ...affair, id: randomUUID(), ownerId: owner.id }, 0)
  const other = await store.save({ ...affair, id: randomUUID(), ownerId: randomUUID() }, 0)
  const original = await store.setPaused(manual.id, '你暂停了')
  await store.setPaused(other.id, '负责人已停用，待改派')
  const changes: string[] = []
  const saved = (a: AffairRecord) => {
    changes.push(a.id)
  }
  await store.setPaused(affair.id, '负责人已停用，待改派')
  expect((await store.read(affair.id)).paused?.reason).toBe('负责人已停用，待改派')
  const restarted = open()
  await restarted.resumeDisabledOwnerAffairs(owner, saved)
  await restarted.resumeDisabledOwnerAffairs(owner, saved)
  expect(changes).toEqual([affair.id])
  expect((await restarted.read(affair.id)).paused).toBeNull()
  expect(await restarted.read(manual.id)).toEqual(original)
  expect((await restarted.read(other.id)).paused?.reason).toBe('负责人已停用，待改派')
})

it('drains the old desk read grant before transferring the directory, and refuses a racing new run', async () => {
  const { dir, affair } = await setup()
  const first = randomUUID(),
    next = randomUUID()
  const home = { kind: 'personal' } as const
  let active = true
  let startAnother = true
  const forgetSessions = vi.fn(async (id: string) => {
    expect(id).toBe(affair.id)
    expect(active).toBe(false)
  })
  const service: AffairDirectoryService = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => home,
    undefined,
    forgetSessions,
    {
      running: () => [],
      active: (id) => active && id === first,
      release: async (id) => {
        expect(id).toBe(first)
        expect((await service.read(affair.id)).ownerId).toBe(first)
        active = startAnother
      },
    },
  )
  const saved = await service.save({ ...affair, ownerId: first, workspaceHome: home }, 0)
  const revision = saved.directory!.revision
  await expect(service.assign(affair.id, next, revision)).rejects.toThrow('新回合')
  expect(forgetSessions).not.toHaveBeenCalled()
  expect((await service.read(affair.id)).ownerId).toBe(first)
  startAnother = false
  forgetSessions.mockRejectedValueOnce(Error('会话未清除'))
  await expect(service.assign(affair.id, next, revision)).rejects.toThrow('会话未清除')
  expect(active).toBe(false)
  expect((await service.read(affair.id)).ownerId).toBe(first)
  expect((await service.assign(affair.id, next, revision)).ownerId).toBe(next)
  expect(forgetSessions).toHaveBeenCalledTimes(2)
  expect((await service.deskFolders(first)).deniedRoots).toContain(saved.directory!.path)
  expect((await service.deskFolders(next)).readRoots).toContain(saved.directory!.path)
})

it('keeps a damaged peer journal outside desk grants without hiding healthy reports', async () => {
  const { dir, affair } = await setup()
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => ({ kind: 'personal' }),
  )
  const ownerId = randomUUID()
  const own = await store.save({ ...affair, ownerId }, 0)
  const other = await store.save({ ...affair, id: randomUUID(), ownerId: randomUUID() }, 0)
  const peer = other.directory!.path
  await writeFile(join(peer, '.owner.json'), 'invalid journal')
  expect(await store.deskFolders(ownerId)).toEqual({
    readRoots: [own.directory!.path],
    deniedRoots: [peer],
  })
})

it('ends a live project grant before creating a new private affair in a custom project folder', async () => {
  const { dir, affair } = await setup()
  const project = await realpath(dir)
  const oldOwner = randomUUID()
  let active = true
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    async () => ({ path: project, custom: true }),
    undefined,
    undefined,
    undefined,
    {
      running: () => (active ? [{ ownerId: oldOwner, workspace: project }] : []),
      active: () => active,
      release: async (id) => {
        expect(id).toBe(oldOwner)
        expect(await readdir(project)).toEqual([])
        active = false
      },
    },
  )
  const created = await store.save(affair, 0)
  expect(active).toBe(false)
  expect(created.directory?.path).toBe(join(project, 'Ibex'))
})

it('keeps a confirmed write scope immutable and audit receipts across concurrent ordinary saves and restart', async () => {
  const { dir, affair: a } = await setup()
  const home = { kind: 'local' as const, path: dir }
  const service = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => home,
      {
        normalize: async () => home,
        locate: async () => ({ status: 'here', path: dir }),
      },
    )
  const store = service()
  await mkdir(join(dir, 'notes'))
  a.ownerId = randomUUID()
  a.writableSubdirs = ['notes']
  await store.save(a, 0)
  const revision = await confirmPlan(store, a, 'owner/repo')
  await expect(store.save({ ...a, writableSubdirs: ['elsewhere'] }, revision)).rejects.toThrow(
    '写入范围',
  )
  await Promise.all([
    store.recordApproval(a.id, a.ownerId, '权限审计回执'),
    store.save(a, revision),
  ])
  const latest = await service().read(a.id)
  expect(latest.writableSubdirs).toEqual(['notes'])
  expect(latest.directory?.autoApprovals).toEqual(['权限审计回执'])
  expect(await store.preview(a.id, '调度.md')).toContain('权限审计回执')
})

it('leaves the last committed journal and log intact when an audit projection conflicts', async () => {
  const { dir, affair } = await setup()
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => ({ kind: 'personal' }),
  )
  affair.ownerId = randomUUID()
  const saved = await store.save(affair, 0)
  await confirmPlan(store, affair, 'test/repo')
  const file = (name: string) => join(saved.directory!.path, name)
  const previous = await readFile(file('.owner.json'), 'utf8')
  const workLog = await readFile(file('工作记录.md'), 'utf8')
  const schedule = await readFile(file('调度.md'), 'utf8')
  await writeFile(file('调度.md'), 'user edit')
  await expect(store.recordApproval(affair.id, affair.ownerId, 'rejected receipt')).rejects.toThrow(
    '修改',
  )
  expect(await readFile(file('.owner.json'), 'utf8')).toBe(previous)
  expect(await readFile(file('工作记录.md'), 'utf8')).toBe(workLog)
  expect(await readFile(file('调度.md'), 'utf8')).toBe('user edit')
  await writeFile(file('调度.md'), schedule)
  await expect(
    store.recordApproval(affair.id, affair.ownerId, 'accepted receipt'),
  ).resolves.toMatchObject({ directory: { autoApprovals: ['accepted receipt'] } })
})

it('keeps revision proposals scoped, versioned, expiring and separate from ordinary saves', async () => {
  const { affair, dir } = await setup()
  const ownerId = randomUUID(),
    peer = randomUUID()
  let home: WorkspaceHome = { kind: 'personal' }
  let busy = false
  const store = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => home,
      undefined,
      undefined,
      undefined,
      { workActive: () => busy, privateRoots: async () => [] },
    )
  const service = store()
  affair.research!.phase = 'ready'
  affair.research!.plan = { scope: '来源', output: '旧交付', repos: ['test/test'] }
  const a = await service.save({ ...affair, ownerId }, 0)
  const changes = { edits: [{ field: 'output' as const, text: '新交付' }] }
  const propose = (revision: number) =>
    service.proposeDeskRevision(ownerId, a.id, revision, changes, [a.directory!.path])
  busy = true
  await expect(propose(1)).rejects.toThrow('owner_running')
  busy = false
  expect((await service.deskSummaries(peer, [a.directory!.path])).items).toEqual([])
  await expect(
    service.proposeDeskRevision(peer, a.id, 1, changes, [a.directory!.path]),
  ).rejects.toThrow('名下')
  home = { kind: 'local', path: dir }
  expect((await service.deskSummaries(ownerId, [a.directory!.path])).items).toEqual([])
  await expect(propose(1)).rejects.toThrow('名下')
  home = { kind: 'personal' }
  await expect(service.proposeDeskRevision(ownerId, a.id, 1, changes, [])).rejects.toThrow('名下')
  const original = await readFile(join(a.directory!.path, '事务配置.md'), 'utf8')
  const pending = (await propose(1)).directory!
  expect(await readFile(join(a.directory!.path, '事务配置.md'), 'utf8')).toBe(original)
  expect((await store().read(a.id)).directory!.deskRevision).toEqual(pending.deskRevision)
  await expect(propose(pending.revision)).rejects.toThrow('先处理')
  const stale = await service.save(a, pending.revision)
  await expect(
    service.decideDeskRevision(a.id, pending.deskRevision!.id, stale.directory!.revision, true),
  ).rejects.toThrow('失效')
  const fresh = (await propose(stale.directory!.revision)).directory!
  await expect(
    service.decideDeskRevision(a.id, pending.deskRevision!.id, fresh.revision, false),
  ).rejects.toThrow('已变化')
  const time = vi.spyOn(Date, 'now').mockReturnValue(fresh.deskRevision!.expiresAt)
  try {
    await expect(
      service.decideDeskRevision(a.id, fresh.deskRevision!.id, fresh.revision, true),
    ).rejects.toThrow('失效')
  } finally {
    time.mockRestore()
  }
  const assigned = await service.assign(a.id, peer, fresh.revision)
  expect(assigned.directory!.deskRevision).toBeUndefined()
  expect(assigned.research!.plan!.output).toBe('旧交付')
})

it('checks project paths again at adoption and recovers a partially written adoption exactly once', async () => {
  const { affair, dir } = await setup(),
    project = await realpath(dir)
  const ownerId = randomUUID(),
    home = { kind: 'local' as const, path: project }
  const privateAlias = join(project, 'profile-alias')
  const make = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => home,
      { normalize: async () => home, locate: async () => ({ status: 'here', path: project }) },
      undefined,
      undefined,
      { workActive: () => false, privateRoots: async () => [privateAlias] },
    )
  const service = make()
  const a = await service.save({ ...affair, ownerId }, 0)
  await confirmPlan(service, a, 'test/test')
  const paused = await service.setPaused(a.id, '你暂停了')
  await mkdir(join(project, 'out'))
  const changes = { add: ['out'], note: '保存到 out' }
  const rev = paused.directory!.revision
  await expect(
    service.proposeDeskRevision(ownerId, a.id, rev, { add: ['../escape'] }, [a.directory!.path]),
  ).rejects.toThrow()
  await expect(
    service.proposeDeskRevision(ownerId, a.id, rev, { add: ['Owner 事务'] }, [a.directory!.path]),
  ).rejects.toThrow('受保护')
  const pending = (
    await service.proposeDeskRevision(ownerId, a.id, rev, changes, [a.directory!.path])
  ).directory!
  await rename(join(project, 'out'), join(project, 'moved'))
  await symlink(tmpdir(), join(project, 'out'))
  const accept = () =>
    service.decideDeskRevision(a.id, pending.deskRevision!.id, pending.revision, true)
  await expect(accept()).rejects.toThrow('符号链接')
  expect((await service.read(a.id)).writableSubdirs).toBeUndefined()
  await rm(join(project, 'out'))
  await rename(join(project, 'moved'), join(project, 'out'))
  await symlink(join(project, 'out'), privateAlias, 'dir')
  await expect(accept()).rejects.toThrow('受保护')
  expect((await service.read(a.id)).writableSubdirs).toBeUndefined()
  await rm(privateAlias)
  const schedule = join(pending.path, '调度.md')
  const savedText = await readFile(schedule, 'utf8')
  await writeFile(schedule, '用户的修改')
  expect((await accept()).directory!.error).toContain('其他修改')
  await writeFile(schedule, savedText)
  const recovered = await make().retry(a.id)
  expect(recovered.directory!.error).toBeUndefined()
  expect(recovered.directory!.deskRevision).toBeUndefined()
  expect(recovered.writableSubdirs).toEqual(['out'])
  expect((await readFile(schedule, 'utf8')).match(/由主聊天提议、用户确认/g)).toHaveLength(1)
  await expect(accept()).rejects.toThrow('版本')
})

it('accepts progress written during the pause prompt but rejects a different assignment or agreement', async () => {
  const { dir, affair } = await setup()
  const directory = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => ({ kind: 'personal' }),
  )
  const a = await directory.save({ ...affair, ownerId: randomUUID() }, 0)
  const revision = await confirmPlan(directory, a, 'test/test')
  const { expected } = new DeskRevisionNeedsPause(a)
  const progress = await directory.note(a.id, '正在核对资料')
  expect(progress.directory!.revision).toBeGreaterThan(revision)
  for (const changed of [
    { ...expected, ownerId: randomUUID() },
    { ...expected, confirmed: false },
    { ...expected, plan: null },
    { ...expected, writableSubdirs: ['output'] },
  ])
    await expect(directory.setPaused(a.id, '修订', changed)).rejects.toThrow('交办已变化')
  const paused = await directory.setPaused(a.id, '修订', expected)
  expect(paused.paused?.reason).toBe('修订')
  expect(paused.research!.log).toContain('正在核对资料')
})

it('does not admit an assignment checked before a concurrent deletion commits', async () => {
  const { affair, dir } = await setup()
  const id = randomUUID()
  const recipient = randomUUID()
  let removed = false
  let entered!: () => void
  let resume!: () => void
  const checking = new Promise<void>((resolve) => {
    entered = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    resume = resolve
  })
  const service = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async (owner) => {
      if (owner === recipient) {
        entered()
        await waiting
      }
      return { kind: 'personal' }
    },
    undefined,
    undefined,
    undefined,
    undefined,
    {
      isDeleted: (owner) => owner === recipient && removed,
      isActive: (owner) => owner !== recipient || !removed,
    },
  )
  const first = await service.save({ ...affair, ownerId: id }, 0)
  const transfer = service.assign(affair.id, recipient, first.directory!.revision)
  await checking
  const profile = {
    id: recipient,
    workspaceHome: { kind: 'personal' },
  } as import('../../shared/owner/profile').OwnerProfile
  expect(
    await service.deletionGate(profile, [], async () => {
      removed = true
    }),
  ).toEqual({ status: 'deleted' })
  resume()
  await expect(transfer).rejects.toThrow('不存在或已停用')
  expect((await service.read(affair.id)).ownerId).toBe(id)
})

it('checks each save subdirectory before creating the next and validates suggested writes at confirmation', async () => {
  const { dir, affair } = await setup()
  const root = await realpath(dir)
  const ownerId = randomUUID()
  const home = { kind: 'personal' } as const
  const defaults = { saveSubdir: '链接/报告', writableSubdirs: ['private'] }
  const service = new AffairDirectoryService(
    join(root, 'index'),
    async () => root,
    undefined,
    async () => home,
    { normalize: async (h) => h, locate: async () => ({ status: 'here', path: root }) },
    undefined,
    undefined,
    { workActive: () => false, privateRoots: async () => [join(root, 'private')] },
    undefined,
    async () => defaults,
  )
  const base = join(root, 'Owner 事务')
  await mkdir(base)
  await mkdir(join(root, 'private'))
  await symlink(join(root, 'private'), join(base, '链接'))
  await expect(service.save({ ...affair, ownerId }, 0)).rejects.toThrow()
  expect(await readdir(join(root, 'private'))).toEqual([])
  defaults.saveSubdir = '周报'
  const a = await service.save({ ...affair, ownerId }, 0)
  expect(a.directory!.path).toBe(join(base, '周报', affair.title))
  expect(a.writableSubdirs).toEqual(['private'])
  expect(a.confirmed).toBe(false)
  await expect(confirmPlan(service, a, 'public/repo')).rejects.toThrow(/受保护/)
  expect((await service.read(a.id)).confirmed).toBe(false)
})

it('persists board edits without starting and adopts only the displayed revision', async () => {
  const { dir, affair } = await setup()
  const ownerId = randomUUID()
  const store = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => ({ kind: 'personal' }),
    )
  const service = store()
  affair.research!.plan = { scope: '芯片', output: '报告', repos: ['test/test'] }
  affair.research!.phase = 'ready'
  const a = await service.save({ ...affair, ownerId }, 0)
  const edited = await service.editPlan(a.id, a.directory!.revision, a.directory!.planEditStamp!, {
    outcomes: [{ text: '引文', required: true }],
    webLimit: 6,
  })
  expect((await store().read(a.id)).research?.plan).toEqual(edited.research?.plan)
  expect(edited.confirmed).toBe(false)
  expect(edited.directory?.boardEdits).toBe(2)
  await expect(service.confirm(a.id, a.directory!.revision)).rejects.toThrow('版本')
  await service.confirm(a.id, edited.directory!.revision)
  const paused = await service.setPaused(a.id, '用户暂停')
  const rev = paused.directory!.revision
  const pending = await service.editPlan(a.id, rev, paused.directory!.planEditStamp!, {
    webLimit: 3,
  })
  expect(pending.research?.plan?.web?.limit).toBe(6)
  await expect(
    service.editPlan(a.id, rev, paused.directory!.planEditStamp!, { webLimit: 2 }),
  ).rejects.toThrow('版本')
  const updated = await service.editPlan(a.id, rev, pending.directory!.planEditStamp!, {
    outcomes: [],
  })
  const id = updated.directory!.deskRevision!.id
  await expect(
    service.decideDeskRevision(a.id, pending.directory!.deskRevision!.id, rev, true),
  ).rejects.toThrow('变化')
  const accepted = await store().decideDeskRevision(a.id, id, rev, true)
  expect(accepted.research?.plan).toMatchObject({ web: { limit: 3 }, outcomes: [] })
  expect(accepted.paused?.reason).toBe('用户暂停')
})

it('rebases board edits over progress receipts on either side of pausing, but rejects changed plans', async () => {
  const { dir, affair } = await setup()
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => ({ kind: 'personal' }),
  )
  affair.research!.plan = { scope: '芯片', output: '报告', repos: ['test/test'] }
  affair.research!.phase = 'ready'
  const a = await store.save({ ...affair, ownerId: randomUUID() }, 0)
  const edit = (base: typeof a, webLimit: number) =>
    store.editPlan(a.id, base.directory!.revision, base.directory!.planEditStamp!, { webLimit })
  const changed = await edit(a, 4)
  await expect(edit(a, 3)).rejects.toThrow('版本已变化')
  expect((await store.read(a.id)).research!.plan!.web!.limit).toBe(4)

  await expect(store.confirm(a.id, displayedPlanVersion(a.directory!))).rejects.toThrow(
    '方案已变化',
  )
  await store.note(a.id, '确认前的进度回执')
  const running = await store.confirm(a.id, displayedPlanVersion(changed.directory!))
  expect(running.research!.log).toContain('确认前的进度回执')
  await store.note(a.id, '开始读取')
  await expect(edit(running, 3)).rejects.toBeInstanceOf(DeskRevisionNeedsPause)
  const paused = await store.setPaused(
    a.id,
    '看板修改方案',
    new DeskRevisionNeedsPause(running).expected,
    {
      revision: running.directory!.revision,
      stamp: running.directory!.planEditStamp!,
    },
  )
  const latest = await store.note(a.id, '读取已结束')
  await expect(edit(running, 3)).rejects.toThrow('版本已变化')
  const staged = await edit(paused, 3)
  expect(latest.directory!.revision).toBeGreaterThan(paused.directory!.revision)
  expect(staged.directory!.deskRevision).toMatchObject({
    revision: latest.directory!.revision,
    changes: { board: { webLimit: 3 } },
  })
  expect(staged.research!.log).toContain('读取已结束')
  await expect(edit(paused, 2)).rejects.toThrow('版本已变化')
})

it('keeps a live outcomes proposal across receipts, including its original click version', async () => {
  const { dir, affair } = await setup()
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => ({ kind: 'personal' }),
    undefined,
    undefined,
    undefined,
    { workActive: () => true, privateRoots: async () => [] },
  )
  const a = await store.save({ ...affair, ownerId: randomUUID() }, 0)
  await confirmPlan(store, a, 'test/test')
  const edit = (changes: Parameters<typeof store.editPlan>[3]) =>
    store.editPlan(a.id, a.directory!.revision, a.directory!.planEditStamp!, changes)
  await expect(edit({ webLimit: 5 })).rejects.toBeInstanceOf(DeskRevisionNeedsPause)
  const outcomes = [{ text: '核对日期', required: true }]
  const proposal = await edit({ outcomes })
  expect(proposal.paused).toBeFalsy()
  expect(proposal.research?.plan?.outcomes).toBeUndefined()
  const latest = await store.note(a.id, '仍在取证')
  expect(latest.directory!.deskRevision!.revision).toBe(latest.directory!.revision)
  expect(latest.directory!.planEditStamp).toBe(proposal.directory!.planEditStamp)
  const accepted = await store.decideDeskRevision(
    a.id,
    proposal.directory!.deskRevision!.id,
    displayedPlanVersion(proposal.directory!),
    true,
  )
  expect(accepted.research!.plan!.outcomes).toEqual(outcomes)
  expect(accepted.research!.log).toContain('仍在取证')
  expect(accepted.paused).toBeFalsy()
})

it('counts current differences from the Bot draft across restart, undo and redraft', async () => {
  const { dir, affair } = await setup()
  const service = () =>
    new AffairDirectoryService(
      join(dir, 'index'),
      async () => dir,
      undefined,
      async () => ({ kind: 'personal' }),
    )
  const store = service()
  const outcomes = [
    { text: '日期', required: true },
    { text: '出处', required: false },
  ]
  affair.research!.phase = 'ready'
  affair.research!.plan = { scope: '资料', output: '报告', repos: ['test/test'], outcomes }
  let a = await store.save({ ...affair, ownerId: randomUUID() }, 0)
  const edit = async (changes: Parameters<typeof store.editPlan>[3]) => {
    a = await service().editPlan(a.id, a.directory!.revision, a.directory!.planEditStamp!, changes)
    return a.directory!.boardEdits
  }
  expect(await edit({ outcomes: outcomes.slice(1) })).toBe(1)
  expect(await edit({ webLimit: 3 })).toBe(2)
  expect(await edit({ webLimit: 5 })).toBe(2)
  expect(await edit({ outcomes })).toBe(1)
  expect(await edit({ webLimit: 0 })).toBe(0)
  expect(await edit({ webLimit: 4 })).toBe(1)
  // A Bot reply can adopt the edited text verbatim as its own new draft.
  a.research!.draftQuestionId = randomUUID()
  a = await store.save(a, a.directory!.revision)
  expect(a.directory!.boardEdits).toBeUndefined()
  expect(await edit({ webLimit: 0 })).toBe(1)
})

it('checks expiration when adopting, with a stable edit stamp across the deadline', async () => {
  const { dir, affair } = await setup()
  const store = new AffairDirectoryService(
    join(dir, 'index'),
    async () => dir,
    undefined,
    async () => ({ kind: 'personal' }),
  )
  const a = await store.save({ ...affair, ownerId: randomUUID() }, 0)
  await confirmPlan(store, a, 'test/test')
  const paused = await store.setPaused(a.id, '用户暂停')
  const proposed = await store.editPlan(
    a.id,
    paused.directory!.revision,
    paused.directory!.planEditStamp!,
    { webLimit: 5 },
  )
  const d = proposed.directory!
  const time = vi.spyOn(Date, 'now').mockReturnValue(d.deskRevision!.expiresAt)
  try {
    expect((await store.read(a.id)).directory!.planEditStamp).toBe(d.planEditStamp)
    await expect(
      store.decideDeskRevision(a.id, d.deskRevision!.id, displayedPlanVersion(d), true),
    ).rejects.toThrow('失效')
    const replacement = await store.editPlan(a.id, d.revision, d.planEditStamp!, {
      outcomes: [{ text: '新要求', required: true }],
    })
    expect(replacement.directory!.deskRevision!.changes.board?.webLimit).toBeUndefined()
  } finally {
    time.mockRestore()
  }
})
