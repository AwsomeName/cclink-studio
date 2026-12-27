import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WebResourceSnapshot } from '../../shared/web-resources/web-resource-types'
import type { WebAffairFlowDiffOperation } from '../../shared/web-affairs/web-affair-types'
import { WebAffairService } from './web-affair-service'
import { WebAffairStore } from './web-affair-store'

const PRINCIPAL_ID = '11111111-1111-4111-8111-111111111111'
const WEBSITE_ID = '22222222-2222-4222-8222-222222222222'
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333'
const ACCOUNT_GROUP_ID = '55555555-5555-4555-8555-555555555555'
const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111'
const WORKSPACE_REF = { kind: 'local' as const, path: '/tmp/workspace' }
const OTHER_WORKSPACE_ID = '44444444-4444-4444-8444-444444444444'
const OTHER_WORKSPACE_REF = { kind: 'local' as const, path: '/tmp/other-workspace' }

describe('WebAffairService', () => {
  let directory: string
  let filePath: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cclink-web-affair-'))
    filePath = join(directory, 'web-affairs.json')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('honors read-only WebAffair files and keeps both snapshots private', async () => {
    const service = createService(filePath)
    await service.load()
    expect((await service.createAffair(validInput(), WORKSPACE_ID)).success).toBe(true)
    const store = new WebAffairStore(filePath)
    const data = await store.load()
    const save = () => store.save(data, { changedAffairIds: [data.affairs[0].id] })
    const bytes = await readFile(filePath)
    await chmod(filePath, 0o444)
    await expect(save()).rejects.toMatchObject({ code: 'EACCES' })
    expect(await readFile(filePath)).toEqual(bytes)
    await chmod(filePath, 0o600)
    await save()
    for (const path of [filePath, store.backupPath])
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    await chmod(store.backupPath, 0o444)
    await expect(save()).rejects.toMatchObject({ code: 'EACCES' })
    await chmod(store.backupPath, 0o600)
    await writeFile(filePath, '{"revision":')
    await expect(save()).rejects.toThrow()
    expect(await readFile(filePath, 'utf8')).toBe('{"revision":')
  })

  it.each(['filePath', 'backupPath', 'recoveryPath'] as const)(
    'refuses a symlink at %s before committing any state',
    async (key) => {
      const service = createService(filePath)
      await service.load()
      expect((await service.createAffair(validInput(), WORKSPACE_ID)).success).toBe(true)
      const store = new WebAffairStore(filePath)
      const snapshot = await store.load()
      const destination = join(directory, 'keep.json')
      await writeFile(destination, 'preserve')
      if (key === 'filePath') await rm(filePath)
      await symlink(destination, store[key])
      await expect(
        store.save(snapshot, { changedAffairIds: [snapshot.affairs[0].id] }),
      ).rejects.toThrow('符号链接')
      expect(await readFile(destination, 'utf8')).toBe('preserve')
    },
  )

  it('archives only the reviewed version, keeps history across startup and rejects late changes', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw Error(created.error.message)
    const { id, updatedAt } = created.data
    const request = {
      action: 'archive' as const,
      id,
      updatedAt,
      closed: true,
      workspaceId: WORKSPACE_ID,
      path: WORKSPACE_REF.path,
    }
    const verify = async () => {}
    expect((await service.archiveWork({ ...request, updatedAt: 'stale' }, verify)).success).toBe(
      false,
    )
    expect(
      (await service.archiveWork({ ...request, workspaceId: OTHER_WORKSPACE_ID }, verify)).success,
    ).toBe(false)
    expect((await service.archiveWork(request, verify)).success).toBe(true)
    await service.flush()
    const next = createService(filePath)
    await next.load()
    expect(next.getProjectSnapshot(WORKSPACE_ID)).toMatchObject({
      success: true,
      data: { affairs: [] },
    })
    expect(next.inspectWork(WORKSPACE_ID)).toMatchObject([{ id, archivedAt: expect.any(String) }])
    expect((await next.archiveWork(request, verify)).success).toBe(false)
    const stored = JSON.parse(await readFile(filePath, 'utf8'))
    expect(stored.affairs[0].events).toEqual(created.data.events)
    expect(stored.affairs[0].flow).toEqual(created.data.flow)
    await next.flush()
  })

  it('creates a persistent linear DAG with explicit resource references', async () => {
    const service = createService(filePath)
    await service.load()
    const result = await service.createAffair(validInput(), WORKSPACE_ID)

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.flow.nodes).toHaveLength(3)
    expect(result.data.flow.edges).toHaveLength(2)
    expect(result.data.flow.nodes.map((node) => node.status)).toEqual([
      'ready',
      'blocked',
      'blocked',
    ])
    expect(result.data.websiteIds).toEqual([WEBSITE_ID])
    expect(result.data.materials[0].name).toBe('license.png')

    const reloaded = createService(filePath)
    await reloaded.load()
    expect(reloaded.getSnapshot()).toMatchObject({
      success: true,
      data: { revision: 1, affairs: [{ title: 'App 上架' }] },
    })
  })

  it('keeps one image-research Attempt across candidate decisions and makes continuation idempotent', async () => {
    const resources = xiaohongshuResourceSnapshot()
    const service = createServiceWithResources(filePath, resources)
    await service.load()
    const created = await service.createImageResearchAffair(
      {
        title: '奥森热门照片',
        accountId: ACCOUNT_ID,
        searchTerms: ['奥森拍照', '奥海拍照'],
        targetCount: 1,
        workspaceRef: WORKSPACE_REF,
      },
      WORKSPACE_ID,
    )
    expect(created).toMatchObject({
      success: true,
      data: { kind: 'image-research', imageResearch: { status: 'draft', targetCount: 1 } },
    })
    if (!created.success) return

    const started = await service.startImageResearch(created.data.id, WORKSPACE_ID)
    if (!started.success) throw new Error(started.error.message)
    const firstAttempt = started.data.attempts[0]
    expect(started.data.attempts).toHaveLength(1)
    expect(firstAttempt.executionGeneration).toBe(1)
    const bound = await service.bindImageResearchAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: firstAttempt.id,
        tabId: 'browser-xhs',
        conversationId: `image-research-${created.data.id}`,
        agentRunId: `run-${firstAttempt.launchOperationId}`,
        browserTaskRunId: '66666666-6666-4666-8666-666666666666',
      },
      WORKSPACE_ID,
    )
    if (!bound.success) throw new Error(bound.error.message)
    const proposed = await service.proposeImageResearchCandidate(
      {
        affairId: created.data.id,
        attemptId: firstAttempt.id,
        executionGeneration: 1,
        launchOperationId: firstAttempt.launchOperationId,
        noteId: '66abc123def456',
        imageIndex: 0,
        title: '奥森湖边拍照',
        authorDisplayName: '测试作者',
        visibleText: ['奥森拍照', '湖边散步'],
        sanitizedPageUrl: 'https://www.xiaohongshu.com/explore/66abc123def456',
        reopenPath: '/explore/66abc123def456',
      },
      WORKSPACE_ID,
    )
    expect(proposed).toMatchObject({
      success: true,
      data: {
        attempts: [{ id: firstAttempt.id, status: 'waiting-human' }],
        imageResearch: { status: 'waiting-human' },
      },
    })
    if (!proposed.success) return
    const candidateId = proposed.data.imageResearch!.currentCandidateId!
    const decided = await service.decideImageResearchCandidate(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        candidateId,
        decision: 'skipped',
      },
      WORKSPACE_ID,
    )
    expect(decided).toMatchObject({
      success: true,
      data: {
        status: 'active',
        attempts: [{ id: firstAttempt.id, status: 'preparing', executionGeneration: 2 }],
        imageResearch: { status: 'searching', currentCandidateId: undefined },
      },
    })
    const replay = await service.decideImageResearchCandidate(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        candidateId,
        decision: 'skipped',
      },
      WORKSPACE_ID,
    )
    expect(replay).toMatchObject({
      success: true,
      data: { attempts: [{ executionGeneration: 2 }] },
    })
    if (!decided.success) return
    const secondAttempt = decided.data.attempts[0]
    const rebound = await service.bindImageResearchAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: firstAttempt.id,
        tabId: 'browser-xhs',
        conversationId: `image-research-${created.data.id}`,
        agentRunId: `run-${secondAttempt.launchOperationId}`,
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
      },
      WORKSPACE_ID,
    )
    if (!rebound.success) throw new Error(rebound.error.message)
    const secondProposal = await service.proposeImageResearchCandidate(
      {
        affairId: created.data.id,
        attemptId: firstAttempt.id,
        executionGeneration: 2,
        launchOperationId: secondAttempt.launchOperationId,
        noteId: '77abc123def456',
        imageIndex: 1,
        title: '奥海回头照',
        visibleText: ['奥海拍照'],
        sanitizedPageUrl: 'https://www.xiaohongshu.com/explore/77abc123def456',
        reopenPath: '/explore/77abc123def456',
      },
      WORKSPACE_ID,
    )
    if (!secondProposal.success) throw new Error(secondProposal.error.message)
    const completed = await service.decideImageResearchCandidate(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        candidateId: secondProposal.data.imageResearch!.currentCandidateId!,
        decision: 'self-saved',
      },
      WORKSPACE_ID,
    )
    expect(completed).toMatchObject({
      success: true,
      data: {
        status: 'completed',
        attempts: [{ id: firstAttempt.id, status: 'succeeded', executionGeneration: 2 }],
        imageResearch: { status: 'completed' },
      },
    })
  })

  it('never restores an ownerless image search as running', async () => {
    const resources = xiaohongshuResourceSnapshot()
    const service = createServiceWithResources(filePath, resources)
    await service.load()
    const created = await service.createImageResearchAffair(
      {
        title: '奥森热门照片',
        accountId: ACCOUNT_ID,
        searchTerms: ['奥森拍照'],
        targetCount: 2,
        workspaceRef: WORKSPACE_REF,
      },
      WORKSPACE_ID,
    )
    if (!created.success) throw new Error(created.error.message)
    const started = await service.startImageResearch(created.data.id, WORKSPACE_ID)
    if (!started.success) throw new Error(started.error.message)
    const persistedGeneration = started.data.attempts[0].executionGeneration
    const persistedLaunchOperationId = started.data.attempts[0].launchOperationId
    await service.flush()

    const restarted = createServiceWithResources(filePath, resources)
    await restarted.load()
    expect(restarted.getProjectSnapshot(WORKSPACE_ID)).toMatchObject({
      success: true,
      data: {
        affairs: [
          {
            attempts: [{ status: 'interrupted' }],
            imageResearch: { status: 'needs-attention' },
          },
        ],
      },
    })

    const resumed = await restarted.startImageResearch(created.data.id, WORKSPACE_ID)
    expect(resumed).toMatchObject({
      success: true,
      data: {
        attempts: [
          {
            status: 'preparing',
            executionGeneration: persistedGeneration,
            launchOperationId: persistedLaunchOperationId,
          },
        ],
        imageResearch: { status: 'searching' },
      },
    })
  })

  it('stores a versioned membership snapshot when an affair references a global account group', async () => {
    const resources = resourceSnapshot()
    resources.accountGroups = [
      {
        id: ACCOUNT_GROUP_ID,
        name: '国内发布矩阵',
        revision: 4,
        accountIds: [ACCOUNT_ID],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]
    const service = new WebAffairService(() => resources, new WebAffairStore(filePath))
    await service.load()
    const created = await service.createAffair(
      { ...validInput(), accountIds: [], accountGroupIds: [ACCOUNT_GROUP_ID] },
      WORKSPACE_ID,
    )

    expect(created).toMatchObject({
      success: true,
      data: {
        workspaceId: WORKSPACE_ID,
        accountIds: [ACCOUNT_ID],
        accountGroupBindings: [
          { groupId: ACCOUNT_GROUP_ID, groupRevision: 4, accountIds: [ACCOUNT_ID] },
        ],
      },
    })
  })

  it('unlocks the next node and preserves completed-node history', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    const firstNode = created.data.flow.nodes[0]

    const updated = await service.updateNode(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: firstNode.id,
        status: 'completed',
        resultNote: '材料已经人工核对',
      },
      WORKSPACE_ID,
    )
    expect(updated).toMatchObject({
      success: true,
      data: {
        status: 'active',
        flow: { nodes: [{ status: 'completed' }, { status: 'ready' }, { status: 'blocked' }] },
      },
    })

    await expect(
      service.updateNode(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: created.data.id,
          nodeId: firstNode.id,
          status: 'ready',
        },
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { code: 'INVALID_TRANSITION' },
    })
  })

  it('rejects accounts that do not belong to the selected principal', async () => {
    const resources = resourceSnapshot()
    resources.accounts[0].principalId = '44444444-4444-4444-8444-444444444444'
    const service = new WebAffairService(() => resources, new WebAffairStore(filePath))
    await service.load()

    await expect(service.createAffair(validInput(), WORKSPACE_ID)).resolves.toMatchObject({
      success: false,
      error: { code: 'INVALID_RESOURCE_REFERENCE' },
    })
  })

  it('fails closed when AI account invocation has not been enabled', async () => {
    const service = new WebAffairService(() => resourceSnapshot(), new WebAffairStore(filePath))
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)

    await expect(
      service.startAttempt(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: created.data.id,
          nodeId: created.data.flow.nodes[0].id,
          accountId: ACCOUNT_ID,
        },
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({
      success: false,
      error: {
        code: 'INVALID_RESOURCE_REFERENCE',
        message: '全局账号的 AI 调用权限尚未确认；请先人工打开网页办理',
      },
    })
  })

  it('keeps affairs project-owned while allowing the same global account in each project', async () => {
    const service = createService(filePath)
    await service.load()

    await expect(service.createAffair(validInput(), OTHER_WORKSPACE_ID)).resolves.toMatchObject({
      success: true,
      data: { workspaceId: OTHER_WORKSPACE_ID },
    })

    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    expect(created).toMatchObject({ success: true, data: { workspaceId: WORKSPACE_ID } })
    expect(service.getProjectSnapshot(WORKSPACE_ID)).toMatchObject({
      success: true,
      data: { workspaceId: WORKSPACE_ID, affairs: [{ title: 'App 上架' }] },
    })
    expect(service.getProjectSnapshot(OTHER_WORKSPACE_ID)).toMatchObject({
      success: true,
      data: { affairs: [{ title: 'App 上架' }] },
    })

    if (!created.success) throw new Error(created.error.message)
    await expect(
      service.updateNode(
        {
          workspaceRef: OTHER_WORKSPACE_REF,
          affairId: created.data.id,
          nodeId: created.data.flow.nodes[0].id,
          status: 'completed',
          resultNote: '跨工作空间调用不应生效',
        },
        OTHER_WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({ success: false, error: { code: 'NOT_FOUND' } })
    const unchanged = service.getProjectSnapshot(WORKSPACE_ID)
    expect(unchanged.success).toBe(true)
    if (unchanged.success) expect(unchanged.data.affairs[0].flow.nodes[0].status).toBe('ready')
  })

  it('lists legacy affairs and assigns one to the selected project while keeping global account refs', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    await service.flush()

    await new WebAffairStore(filePath).save(
      {
        schemaVersion: 9,
        revision: 2,
        affairs: [
          {
            ...created.data,
            workspaceId: null,
            workspaceRef: { kind: 'global' },
          },
        ],
      },
      { changedAffairIds: [created.data.id] },
    )
    const reloaded = createService(filePath)
    await reloaded.load()

    expect(reloaded.getProjectSnapshot(WORKSPACE_ID)).toMatchObject({
      success: true,
      data: {
        affairs: [],
        unassignedAffairCount: 1,
        unassignedAffairs: [
          {
            id: created.data.id,
            title: 'App 上架',
            accountCount: 1,
            sourceWorkspaceRef: { kind: 'global' },
          },
        ],
      },
    })
    const claimed = await reloaded.claimLegacyAffair(
      { workspaceRef: OTHER_WORKSPACE_REF, affairId: created.data.id },
      OTHER_WORKSPACE_ID,
    )
    expect(claimed).toMatchObject({
      success: true,
      data: {
        workspaceId: OTHER_WORKSPACE_ID,
        workspaceRef: OTHER_WORKSPACE_REF,
        events: expect.arrayContaining([expect.objectContaining({ type: 'workspace-assigned' })]),
      },
    })
    expect(reloaded.getProjectSnapshot(OTHER_WORKSPACE_ID)).toMatchObject({
      success: true,
      data: { unassignedAffairCount: 0, unassignedAffairs: [], affairs: [{ id: created.data.id }] },
    })
    await reloaded.flush()
  })

  it('revises a mutable flow into a parallel DAG and locks completed history', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    const [first, second, third] = created.data.flow.nodes
    const branchId = 'new:parallel-branch'

    const revised = await service.reviseFlow(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        expectedVersion: 1,
        nodes: [
          toRevision(first),
          toRevision(second),
          toRevision(third),
          {
            id: branchId,
            title: '并行核对账号权限',
            type: 'verification',
            executor: 'user',
            accountIds: [ACCOUNT_ID],
            materialIds: created.data.materials.map((item) => item.id),
            successCriteria: ['权限已核对'],
          },
        ],
        edges: [
          { fromNodeId: first.id, toNodeId: second.id },
          { fromNodeId: first.id, toNodeId: branchId },
          { fromNodeId: second.id, toNodeId: third.id },
          { fromNodeId: branchId, toNodeId: third.id },
        ],
      },
      WORKSPACE_ID,
    )
    expect(revised.success).toBe(true)
    if (!revised.success) return
    expect(revised.data.flow.version).toBe(2)
    expect(revised.data.flow.nodes.some((node) => node.title === '并行核对账号权限')).toBe(true)

    const completed = await service.updateNode(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: first.id,
        status: 'completed',
        resultNote: '要求已确认',
      },
      WORKSPACE_ID,
    )
    if (!completed.success) throw new Error(completed.error.message)
    await expect(
      service.reviseFlow(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: created.data.id,
          expectedVersion: 2,
          nodes: completed.data.flow.nodes.filter((node) => node.id !== first.id).map(toRevision),
          edges: [],
        },
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({ success: false, error: { code: 'IMMUTABLE_HISTORY' } })
  })

  it.each([
    ['cycle', 'INVALID_INPUT'],
    ['foreign-account', 'INVALID_RESOURCE_REFERENCE'],
    ['foreign-material', 'INVALID_RESOURCE_REFERENCE'],
    ['missing-node', 'INVALID_INPUT'],
    ['duplicate-node', 'INVALID_INPUT'],
    ['history-content', 'IMMUTABLE_HISTORY'],
    ['history-edge', 'IMMUTABLE_HISTORY'],
  ])('rejects a %s revision without changing memory or disk', async (scenario, code) => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    const completed = await service.updateNode(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: created.data.flow.nodes[0].id,
        status: 'completed',
        resultNote: '准备材料已完成',
      },
      WORKSPACE_ID,
    )
    if (!completed.success) throw new Error(completed.error.message)
    const [first, second, third] = completed.data.flow.nodes
    const nodes = completed.data.flow.nodes.map(toRevision)
    let edges = completed.data.flow.edges.map(({ fromNodeId, toNodeId }) => ({
      fromNodeId,
      toNodeId,
    }))
    if (scenario === 'cycle') edges.push({ fromNodeId: third.id, toNodeId: second.id })
    if (scenario === 'foreign-account') nodes[1].accountIds = [OTHER_WORKSPACE_ID]
    if (scenario === 'foreign-material') nodes[1].materialIds = [OTHER_WORKSPACE_ID]
    if (scenario === 'missing-node') edges.push({ fromNodeId: second.id, toNodeId: 'missing' })
    if (scenario === 'duplicate-node') nodes.push(toRevision(second))
    if (scenario === 'history-content') nodes[0].title = '改写历史'
    if (scenario === 'history-edge') edges = edges.filter((edge) => edge.fromNodeId !== first.id)
    const before = service.getSnapshot()
    const storedBefore = await readFile(filePath, 'utf8')

    await expect(
      service.reviseFlow(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: completed.data.id,
          expectedVersion: completed.data.flow.version,
          nodes,
          edges,
        },
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({ success: false, error: { code } })
    expect(service.getSnapshot()).toEqual(before)
    expect(await readFile(filePath, 'utf8')).toBe(storedBefore)
    await service.flush()
  })

  it('serializes competing revisions and persists only the matching flow version', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    const input = {
      workspaceRef: WORKSPACE_REF,
      affairId: created.data.id,
      expectedVersion: 1,
      nodes: created.data.flow.nodes.map(toRevision),
      edges: created.data.flow.edges.map(({ fromNodeId, toNodeId }) => ({ fromNodeId, toNodeId })),
    }
    const [accepted, stale] = await Promise.all([
      service.reviseFlow(input, WORKSPACE_ID),
      service.reviseFlow(input, WORKSPACE_ID),
    ])
    expect(accepted).toMatchObject({ success: true, data: { flow: { version: 2 } } })
    expect(stale).toMatchObject({ success: false, error: { code: 'FLOW_VERSION_CONFLICT' } })
    const beforeRestart = service.getSnapshot()
    await service.flush()
    const reloaded = createService(filePath)
    await reloaded.load()
    expect(reloaded.getSnapshot()).toEqual(beforeRestart)
    await reloaded.flush()
  })

  it('detects changed and missing local materials instead of assuming they are usable', async () => {
    const materialPath = join(directory, 'license.png')
    await writeFile(materialPath, 'first')
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(
      { ...validInput(), materialPaths: [materialPath] },
      WORKSPACE_ID,
    )
    if (!created.success) throw new Error(created.error.message)
    expect(created.data.materials[0].state).toBe('available')

    await writeFile(materialPath, 'changed-content')
    const changed = await service.inspectMaterials(
      { workspaceRef: WORKSPACE_REF, affairId: created.data.id },
      WORKSPACE_ID,
    )
    expect(changed).toMatchObject({ success: true, data: { materials: [{ state: 'changed' }] } })

    await rm(materialPath)
    const missing = await service.inspectMaterials(
      { workspaceRef: WORKSPACE_REF, affairId: created.data.id },
      WORKSPACE_ID,
    )
    expect(missing).toMatchObject({ success: true, data: { materials: [{ state: 'missing' }] } })
  })

  it('persists AI attempt correlation, handoff, re-observation and side-effect de-duplication', async () => {
    const materialPath = join(directory, 'license.png')
    await writeFile(materialPath, 'material')
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(
      { ...validInput(), materialPaths: [materialPath] },
      WORKSPACE_ID,
    )
    if (!created.success) throw new Error(created.error.message)
    const node = created.data.flow.nodes[0]
    const started = await service.startAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: node.id,
        accountId: ACCOUNT_ID,
      },
      WORKSPACE_ID,
    )
    if (!started.success) throw new Error(started.error.message)
    const attempt = started.data.attempts[0]
    const bound = await service.bindAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: attempt.id,
        tabId: 'tab-affair',
        conversationId: 'conversation-affair',
        agentRunId: 'run-affair',
        browserTaskRunId: '55555555-5555-4555-8555-555555555555',
      },
      WORKSPACE_ID,
    )
    expect(bound).toMatchObject({ success: true, data: { attempts: [{ status: 'running-ai' }] } })
    const handed = await service.handoffAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: attempt.id,
        reason: '需要验证码',
      },
      WORKSPACE_ID,
    )
    expect(handed).toMatchObject({ success: true, data: { status: 'needs-attention' } })
    const returned = await service.returnAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: attempt.id,
        observationSummary: '验证码已完成，页面停留在预览页',
        url: 'https://appstoreconnect.apple.com/apps/preview',
      },
      WORKSPACE_ID,
    )
    expect(returned).toMatchObject({
      success: true,
      data: { attempts: [{ status: 'running-ai', evidence: [{ kind: 'observation' }] }] },
    })
    const confirmed = await service.confirmFinalAction(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: attempt.id,
        summary: '确认提交当前表单',
      },
      WORKSPACE_ID,
    )
    if (!confirmed.success) throw new Error(confirmed.error.message)
    const failed = await service.finishAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: attempt.id,
        outcome: 'failed',
        summary: '提交后页面超时',
      },
      WORKSPACE_ID,
    )
    if (!failed.success) throw new Error(failed.error.message)

    const retried = await service.startAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: node.id,
        accountId: ACCOUNT_ID,
      },
      WORKSPACE_ID,
    )
    if (!retried.success) throw new Error(retried.error.message)
    const retry = retried.data.attempts[1]
    await service.bindAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        attemptId: retry.id,
        tabId: 'tab-retry',
        conversationId: 'conversation-retry',
        agentRunId: 'run-retry',
        browserTaskRunId: '66666666-6666-4666-8666-666666666666',
      },
      WORKSPACE_ID,
    )
    await expect(
      service.confirmFinalAction(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: created.data.id,
          attemptId: retry.id,
          summary: '再次提交',
        },
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({ success: false, error: { code: 'CONFIRMATION_REQUIRED' } })
  })

  it('marks in-process attempts interrupted on restart instead of restoring a fake run', async () => {
    const materialPath = join(directory, 'license.png')
    await writeFile(materialPath, 'material')
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(
      { ...validInput(), materialPaths: [materialPath] },
      WORKSPACE_ID,
    )
    if (!created.success) throw new Error(created.error.message)
    const started = await service.startAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: created.data.flow.nodes[0].id,
        accountId: ACCOUNT_ID,
      },
      WORKSPACE_ID,
    )
    if (!started.success) throw new Error(started.error.message)
    await service.flush()

    const reloaded = createService(filePath)
    await reloaded.load()
    const snapshot = reloaded.getSnapshot()
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    expect(snapshot.data.affairs[0].status).toBe('needs-attention')
    expect(snapshot.data.affairs[0].attempts[0].status).toBe('interrupted')
    expect(snapshot.data.affairs[0].flow.nodes[0].status).toBe('waiting-human')
    await reloaded.flush()
  })

  it('persists missed external checks, bounded backoff and rejection correction nodes', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair({ ...validInput(), materialPaths: [] }, WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    const first = created.data.flow.nodes[0]
    const completed = await service.updateNode(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: first.id,
        status: 'completed',
        resultNote: '准备完成',
      },
      WORKSPACE_ID,
    )
    if (!completed.success) throw new Error(completed.error.message)
    const reviewNode = completed.data.flow.nodes[1]
    const scheduled = await service.scheduleCheck(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: reviewNode.id,
        nextCheckAt: new Date(Date.now() - 60_000).toISOString(),
        intervalMinutes: 60,
        maxIntervalMinutes: 240,
        maxChecks: 3,
      },
      WORKSPACE_ID,
    )
    if (!scheduled.success) throw new Error(scheduled.error.message)
    await service.flush()

    const reloaded = createService(filePath)
    await reloaded.load()
    const snapshot = reloaded.getSnapshot()
    if (!snapshot.success) throw new Error(snapshot.error.message)
    expect(snapshot.data.affairs[0].waitPlans[0].status).toBe('missed')
    const checkStarted = await reloaded.startAttempt(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: reviewNode.id,
        accountId: ACCOUNT_ID,
      },
      WORKSPACE_ID,
    )
    expect(checkStarted).toMatchObject({
      success: true,
      data: { attempts: [{ nodeId: reviewNode.id, status: 'preparing' }] },
    })
    const unchanged = await reloaded.completeCheck(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: reviewNode.id,
        outcome: 'unchanged',
        summary: '官网仍显示审核中',
      },
      WORKSPACE_ID,
    )
    expect(unchanged).toMatchObject({
      success: true,
      data: {
        attempts: [
          {
            nodeId: reviewNode.id,
            status: 'succeeded',
            evidence: [{ kind: 'official-response', summary: '官网仍显示审核中' }],
          },
        ],
        waitPlans: [{ status: 'scheduled', checkCount: 1 }],
      },
    })
    const rejected = await reloaded.completeCheck(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        nodeId: reviewNode.id,
        outcome: 'rejected',
        summary: '官方要求补充主体证明',
      },
      WORKSPACE_ID,
    )
    expect(rejected.success).toBe(true)
    if (!rejected.success) return
    expect(rejected.data.flow.version).toBe(2)
    expect(
      rejected.data.flow.nodes.some(
        (node) => node.title.includes('驳回补正') && node.status === 'ready',
      ),
    ).toBe(true)
    await reloaded.flush()
  })

  it.each([
    ['cycle', 'INVALID_INPUT'],
    ['history-edge', 'IMMUTABLE_HISTORY'],
    ['missing-node', 'NOT_FOUND'],
  ])(
    'keeps a failed %s proposal pending without applying earlier operations',
    async (scenario, code) => {
      const service = createService(filePath)
      await service.load()
      const created = await service.createAffair(validInput(), WORKSPACE_ID)
      if (!created.success) throw new Error(created.error.message)
      const completed = await service.updateNode(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: created.data.id,
          nodeId: created.data.flow.nodes[0].id,
          status: 'completed',
          resultNote: '准备材料已完成',
        },
        WORKSPACE_ID,
      )
      if (!completed.success) throw new Error(completed.error.message)
      const [, second, third] = completed.data.flow.nodes
      const invalidOperation: WebAffairFlowDiffOperation =
        scenario === 'cycle'
          ? { kind: 'add-edge', fromNodeId: third.id, toNodeId: second.id }
          : scenario === 'history-edge'
            ? { kind: 'remove-edge', edgeId: completed.data.flow.edges[0].id }
            : { kind: 'update-node', nodeId: OTHER_WORKSPACE_ID, title: '不存在的节点' }
      const proposed = await service.proposeFlowDiff(
        {
          workspaceRef: WORKSPACE_REF,
          affairId: created.data.id,
          baseVersion: 1,
          reason: '验证失败时不提交部分变更',
          operations: [
            { kind: 'update-node', nodeId: second.id, title: '不应写入的修改' },
            invalidOperation,
          ],
          impacts: [],
          proposedBy: 'ai',
        },
        WORKSPACE_ID,
      )
      if (!proposed.success) throw new Error(proposed.error.message)
      const before = service.getSnapshot()
      const storedBefore = await readFile(filePath, 'utf8')
      await expect(
        service.decideFlowProposal(
          {
            workspaceRef: WORKSPACE_REF,
            affairId: created.data.id,
            proposalId: proposed.data.flowProposals[0].id,
            decision: 'accept',
          },
          WORKSPACE_ID,
        ),
      ).resolves.toMatchObject({ success: false, error: { code } })
      expect(service.getSnapshot()).toEqual(before)
      expect(await readFile(filePath, 'utf8')).toBe(storedBefore)
      await service.flush()
      const reloaded = createService(filePath)
      await reloaded.load()
      expect(reloaded.getSnapshot()).toEqual(before)
      await reloaded.flush()
    },
  )

  it('stores an AI flow diff as a proposal and only applies it after user acceptance', async () => {
    const service = createService(filePath)
    await service.load()
    const created = await service.createAffair(validInput(), WORKSPACE_ID)
    if (!created.success) throw new Error(created.error.message)
    const proposed = await service.proposeFlowDiff(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        baseVersion: 1,
        reason: '实际网页要求先验证手机号',
        operations: [
          {
            kind: 'add-node',
            tempId: 'phone-check',
            title: '验证手机号',
            nodeType: 'human-task',
            executor: 'user',
          },
          { kind: 'add-edge', fromNodeId: created.data.flow.nodes[0].id, toNodeId: 'phone-check' },
        ],
        impacts: ['新增人工验证步骤'],
        proposedBy: 'ai',
      },
      WORKSPACE_ID,
    )
    expect(proposed).toMatchObject({
      success: true,
      data: {
        status: 'needs-attention',
        flow: { version: 1 },
        flowProposals: [{ status: 'pending' }],
      },
    })
    if (!proposed.success) return
    const accepted = await service.decideFlowProposal(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: created.data.id,
        proposalId: proposed.data.flowProposals[0].id,
        decision: 'accept',
      },
      WORKSPACE_ID,
    )
    expect(accepted.success).toBe(true)
    if (!accepted.success) return
    expect(accepted.data.flow.version).toBe(2)
    expect(accepted.data.flow.nodes.some((node) => node.title === '验证手机号')).toBe(true)
    expect(accepted.data.flowProposals[0].status).toBe('accepted')
  })
})

function createService(filePath: string): WebAffairService {
  return createServiceWithResources(filePath, resourceSnapshot())
}

function createServiceWithResources(
  filePath: string,
  resources: WebResourceSnapshot,
): WebAffairService {
  return new WebAffairService(
    () => resources,
    new WebAffairStore(filePath),
    undefined,
    undefined,
    (_workspaceId, accountId) => {
      const account = resources.accounts.find((item) => item.id === accountId)
      const website = resources.websites.find((item) => item.id === account?.websiteId)
      if (!account || !website) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '网站账号不存在' },
        }
      }
      return {
        success: true,
        data: {
          webResourceRef: { accountId: account.id },
          title: website.name,
          entryUrl: website.entryUrl,
          browserProfileId: account.browserProfileId,
        },
      }
    },
  )
}

function xiaohongshuResourceSnapshot(): WebResourceSnapshot {
  const snapshot = resourceSnapshot()
  snapshot.websites[0] = {
    ...snapshot.websites[0],
    name: '小红书',
    origin: 'https://www.xiaohongshu.com',
    entryUrl: 'https://www.xiaohongshu.com/explore',
  }
  snapshot.accounts[0] = {
    ...snapshot.accounts[0],
    label: '小红书主账号',
    browserProfileId: 'xiaohongshu-main',
  }
  return snapshot
}

function validInput() {
  return {
    title: 'App 上架',
    objective: '提交审核并取得明确结果',
    principalId: PRINCIPAL_ID,
    accountIds: [ACCOUNT_ID],
    materialPaths: ['/tmp/license.png'],
    nodeTitles: ['准备材料', '提交审核', '等待结果'],
    workspaceRef: WORKSPACE_REF,
  }
}

function resourceSnapshot(): WebResourceSnapshot {
  const now = new Date().toISOString()
  return {
    schemaVersion: 3,
    revision: 1,
    websites: [
      {
        id: WEBSITE_ID,
        name: 'App Store Connect',
        origin: 'https://appstoreconnect.apple.com',
        entryUrl: 'https://appstoreconnect.apple.com/apps',
        createdAt: now,
        updatedAt: now,
      },
    ],
    principals: [
      {
        id: PRINCIPAL_ID,
        kind: 'company',
        name: 'Example Ltd.',
        createdAt: now,
        updatedAt: now,
      },
    ],
    accounts: [
      {
        id: ACCOUNT_ID,
        websiteId: WEBSITE_ID,
        principalId: PRINCIPAL_ID,
        label: 'Release',
        browserProfileId: 'release',
        createdAt: now,
        updatedAt: now,
      },
    ],
    accountGroups: [],
  }
}

function toRevision(node: {
  id: string
  title: string
  description?: string
  type: 'web-task' | 'human-task' | 'wait-external' | 'verification'
  executor: 'ai' | 'user' | 'external'
  accountIds: string[]
  materialIds: string[]
  successCriteria: string[]
}) {
  return {
    id: node.id,
    title: node.title,
    description: node.description,
    type: node.type,
    executor: node.executor,
    accountIds: node.accountIds,
    materialIds: node.materialIds,
    successCriteria: node.successCriteria,
  }
}
