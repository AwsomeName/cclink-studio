import { utimes, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { planPhoneDelivery } from '../android/phone-delivery'
import { FileService } from '../fs/file-service'
import { WebAffairService } from '../web-affairs/web-affair-service'
import { WebAffairStore } from '../web-affairs/web-affair-store'
import { ArticlePublishingService } from './article-publishing-service'
import { inspectManuscript, verifyManuscript } from './manuscript'
import { publishingConversationId } from '../../shared/article-publishing/submission'
import { inspectManuscriptInputSchema } from '../../shared/article-publishing/article-publishing-schema'

let base: string
let root: string
let folder: string
let markdown: string
const workspaceId = randomUUID()
const accountId = randomUUID()
const principalId = randomUUID()
const websiteId = randomUUID()
const stamp = new Date().toISOString()
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'studio-manuscript-')))
  root = join(base, 'project')
  folder = join(root, '稿件')
  markdown = join(folder, '正文.md')
  await mkdir(join(folder, '配图'), { recursive: true })
  await writeFile(markdown, '# 测试投稿\n\n正文')
  await writeFile(join(folder, '配图', '截图.png'), 'png')
  await writeFile(join(folder, '演示.gif'), 'gif')
  await writeFile(join(folder, '录像.mp4'), 'video')
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it('rejects links and traversal even for a preview without a submission binding', async () => {
  const { api, workspaceRef } = service()
  const linked = join(root, 'link.md')
  await symlink(markdown, linked)
  for (const markdownPath of [linked, folder + '/配图/../正文.md']) {
    expect(await api.inspectSource({ workspaceRef, markdownPath })).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('符号链接') },
    })
  }
})

it('rejects an image link to a workspace file even without a folder binding', async () => {
  const { api, workspaceRef } = service()
  await symlink(join(folder, '配图', '截图.png'), join(folder, 'linked.png'))
  await writeFile(markdown, '![替换](./linked.png)')
  const preview = await api.inspectSource({ workspaceRef, markdownPath: markdown })
  expect(preview).toMatchObject({
    success: true,
    data: { blockers: [expect.stringContaining('符号链接')] },
  })
})

function service(platform = 'csdn') {
  const owner = new WebAffairService(
    () => ({
      revision: 1,
      schemaVersion: 3,
      accountGroups: [],
      websites: [
        {
          id: websiteId,
          name: platform,
          origin: platform === 'csdn' ? 'https://www.csdn.net' : 'https://www.xiaohongshu.com',
          entryUrl: 'https://www.csdn.net',
          createdAt: stamp,
          updatedAt: stamp,
        },
      ],
      accounts: [
        {
          id: accountId,
          principalId,
          websiteId,
          browserProfileId: 'profile',
          label: '测试',
          createdAt: stamp,
          updatedAt: stamp,
        },
      ],
      principals: [
        { id: principalId, name: '测试', kind: 'personal', createdAt: stamp, updatedAt: stamp },
      ],
    }),
    new WebAffairStore(join(base, 'affairs.json')),
  )
  const confirmSubmission = vi.fn(async () => false)
  const api = new ArticlePublishingService(
    new FileService({ getActiveWorkspace: () => root }),
    owner,
    undefined,
    {
      confirmSubmission,
      getAgentBridge: () => null,
      getBrowserManager: () => null,
      getPlaywrightBridge: () => null,
      getBrowserTaskRuntime: () => null,
    },
  )
  return { owner, api, confirmSubmission, workspaceRef: { kind: 'local' as const, path: root } }
}
it('recognizes one root body, nested media and separate Markdown with stable project/platform bindings', async () => {
  const manuscript = await inspectManuscript(root, workspaceId, folder, 'zhihu')
  expect(manuscript.files.map((f) => f.kind).sort()).toEqual(['gif', 'image', 'markdown', 'video'])
  expect(manuscript.ref.markdownPath).toBe(markdown)
  expect(await verifyManuscript(root, workspaceId, manuscript.ref, markdown)).toEqual(manuscript)
  expect((await inspectManuscript(root, workspaceId, folder, 'csdn')).ref.key).not.toEqual(
    manuscript.ref.key,
  )
  await expect(verifyManuscript(root, randomUUID(), manuscript.ref, markdown)).rejects.toThrow(
    '已变化',
  )
  const other = join(folder, '文章.markdown')
  await writeFile(other, '# 另一篇')
  await expect(inspectManuscript(root, workspaceId, folder, 'zhihu')).rejects.toThrow('多篇')
  expect((await inspectManuscript(root, workspaceId, other, 'zhihu')).files).toHaveLength(1)
})
it('rejects traversal, root, non-manuscripts, forged keys, inactive projects and links at every depth', async () => {
  const { api, workspaceRef } = service()
  const read = (path: string) => inspectManuscript(root, workspaceId, path, 'csdn')
  const ref = (await read(folder)).ref
  expect(
    inspectManuscriptInputSchema.safeParse({
      workspaceRef,
      platform: 'csdn',
      path: folder,
      key: 'foreign',
    }).success,
  ).toBe(false)
  expect(
    (
      await api.inspectManuscript(
        { workspaceRef: { kind: 'local', path: base }, path: folder, platform: 'csdn' },
        workspaceId,
      )
    ).success,
  ).toBe(false)
  await expect(
    verifyManuscript(root, workspaceId, { ...ref, key: 'wrong' }, markdown),
  ).rejects.toThrow('已变化')
  await expect(
    verifyManuscript(root, workspaceId, ref, folder + '/../稿件/正文.md'),
  ).rejects.toThrow()
  const task = join(root, 'task.work.md')
  await writeFile(task, '')
  for (const path of [root, task, base, root + '/稿件/../稿件', join(folder, '演示.gif')])
    await expect(read(path)).rejects.toThrow()
  await symlink(folder, join(root, 'link'))
  await symlink(markdown, join(root, 'link.md'))
  await expect(read(join(root, 'link', '正文.md'))).rejects.toThrow('符号链接')
  await expect(read(join(root, 'link.md'))).rejects.toThrow('符号链接')
  await symlink(base, join(folder, '配图', 'outside'))
  await expect(read(folder)).rejects.toThrow('符号链接')
  await expect(verifyManuscript(root, workspaceId, ref, markdown)).rejects.toThrow('符号链接')
})
it('persists one WebAffair under concurrent creates and stops before execution when authorization is cancelled', async () => {
  const { owner, api, workspaceRef, confirmSubmission } = service()
  await owner.load()
  try {
    const submission = (await inspectManuscript(root, workspaceId, folder, 'csdn')).ref
    const input = {
      workspaceRef,
      accountId,
      submission,
      markdownPath: markdown,
      fields: { title: '测试投稿', summary: '', tags: [], category: '' },
    }
    const results = await Promise.all([
      api.createTask(input, workspaceId),
      api.createTask(input, workspaceId),
    ])
    expect(results.filter((r) => r.success)).toHaveLength(1)
    const result = results.find((r) => r.success)
    if (!result?.success) throw Error(JSON.stringify(results))
    const affairId = result.data.id
    expect(publishingConversationId(result.data)).toBe('article-publishing-' + submission.key)
    expect(await api.startTask({ workspaceRef, affairId }, workspaceId)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('未授权') },
    })
    expect(confirmSubmission).toHaveBeenCalledOnce()
    expect(
      (
        await api.startTask(
          {
            workspaceRef,
            affairId,
            csdnRetry: {
              previousEffectKey: 'old',
              observedGeneration: 1,
              acceptPossibleDuplicate: true,
            },
          },
          workspaceId,
        )
      ).success,
    ).toBe(false)
    expect((await owner.acquireArticlePublishingAttempt(affairId, workspaceId)).success).toBe(false)
  } finally {
    await owner.flush()
  }
  const restarted = service().owner
  await restarted.load()
  try {
    expect(restarted.getProjectSnapshot(workspaceId)).toMatchObject({
      success: true,
      data: {
        affairs: [
          {
            submission: { path: folder },
            attempts: [],
            articlePublishing: { execution: { status: 'draft' } },
          },
        ],
      },
    })
  } finally {
    await restarted.flush()
  }
})
it('only sends supported folder pictures to the Android pipeline and refuses web creation on Xiaohongshu', async () => {
  const { owner, api, workspaceRef } = service('xiaohongshu')
  await owner.load()
  try {
    const submission = (await inspectManuscript(root, workspaceId, folder, 'xiaohongshu')).ref
    const input = { workspaceRef, submission, markdownPath: markdown }
    const preview = await api.inspectSource(input, workspaceId)
    if (!preview.success) throw Error(preview.error.message)
    expect(preview.data.phoneImagePaths?.slice().sort()).toEqual(
      [join(folder, '演示.gif'), join(folder, '配图', '截图.png')].sort(),
    )
    expect(
      (
        await api.createTask(
          {
            ...input,
            accountId,
            fields: { title: '测试投稿', summary: '', tags: [], category: '' },
          },
          workspaceId,
        )
      ).success,
    ).toBe(false)
    const extra = join(root, '链接.png')
    await symlink(join(folder, '配图', '截图.png'), extra)
    for (const path of [extra, join(folder, '录像.mp4')]) {
      expect(
        (
          await owner.createAffair(
            {
              workspaceRef,
              submission,
              title: '投递',
              objective: '人工提交',
              principalId,
              accountIds: [accountId],
              materialPaths: [markdown, path],
              nodeTitles: ['传送', '打开', '提交', '凭据'],
              phoneDelivery: {
                platform: 'xiaohongshu',
                serial: 'USB',
                packageName: 'com.xingin.xhs',
              },
            },
            workspaceId,
          )
        ).success,
      ).toBe(false)
    }
    const result = await owner.createAffair(
      {
        workspaceRef,
        submission,
        title: '投递',
        objective: '人工提交',
        principalId,
        accountIds: [accountId],
        materialPaths: [markdown, ...preview.data.phoneImagePaths!],
        nodeTitles: ['传送', '打开', '提交', '凭据'],
        phoneDelivery: { platform: 'xiaohongshu', serial: 'USB', packageName: 'com.xingin.xhs' },
      },
      workspaceId,
    )
    expect(result).toMatchObject({
      success: true,
      data: { submission, kind: 'generic', phoneDelivery: { platform: 'xiaohongshu' } },
    })
  } finally {
    await owner.flush()
  }
})

it('refuses a changed phone image both before registration and on transfer even with equal size and timestamp', async () => {
  const { owner, api, workspaceRef } = service('xiaohongshu')
  await owner.load()
  try {
    const image = join(folder, '配图', '截图.png')
    const write = async (bytes: string) => {
      await writeFile(image, bytes)
      await utimes(image, 1735000000, 1735000000)
    }
    await write('png')
    const submission = (await inspectManuscript(root, workspaceId, folder, 'xiaohongshu')).ref
    const preview = await api.inspectSource(
      { workspaceRef, submission, markdownPath: markdown },
      workspaceId,
    )
    if (!preview.success) throw Error(preview.error.message)
    const materialsHash = preview.data.phoneMaterialsHash
    expect(materialsHash).toMatch(/^[a-f0-9]{64}$/u)
    const create = () =>
      owner.createAffair(
        {
          workspaceRef,
          submission,
          title: '投递',
          objective: '人工提交',
          principalId,
          accountIds: [accountId],
          materialPaths: [markdown, ...preview.data.phoneImagePaths!],
          nodeTitles: ['传送', '打开', '提交', '凭据'],
          phoneDelivery: {
            platform: 'xiaohongshu',
            serial: 'USB',
            packageName: 'com.xingin.xhs',
            materialsHash,
          },
        },
        workspaceId,
      )
    await write('new')
    expect(await create()).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('已变化') },
    })
    await write('png')
    const result = await create()
    if (!result.success) throw Error(result.error.message)
    expect(result.data.phoneDelivery?.materialsHash).toBe(materialsHash)
    const plan = () =>
      planPhoneDelivery({ affair: result.data, serial: 'USB', workspacePath: root })
    expect(await plan()).toHaveLength(3)
    await write('new')
    await expect(plan()).rejects.toThrow('投递原稿或图片已变化')
  } finally {
    await owner.flush()
  }
})

it('treats the writing outline as an attachment, never the folder body, and still rejects ambiguous bodies', async () => {
  const scan = () => inspectManuscript(root, workspaceId, folder, 'juejin')
  await writeFile(join(folder, '大纲.md'), '# 大纲')
  const manuscript = await scan()
  expect(manuscript.files.filter((f) => f.kind === 'markdown').map((f) => f.path)).toEqual([
    markdown,
  ])
  expect(manuscript.files.find((f) => f.name === '大纲.md')?.kind).toBe('file')
  expect(await verifyManuscript(root, workspaceId, manuscript.ref, markdown)).toEqual(manuscript)
  const extra = join(folder, '其他.md')
  await writeFile(extra, '# 附加文章')
  await expect(scan()).rejects.toThrow('多篇')
  await rm(extra)
  await rm(markdown)
  await expect(scan()).rejects.toThrow('正文')
})

it('denies fresh attempts for an unknown result even with the correct revision and no retry flag', async () => {
  const { owner, api, workspaceRef } = service()
  await owner.load()
  const submission = (await inspectManuscript(root, workspaceId, folder, 'csdn')).ref
  const result = await api.createTask(
    {
      workspaceRef,
      accountId,
      submission,
      markdownPath: markdown,
      fields: { title: '稿件', summary: '', tags: [], category: '' },
    },
    workspaceId,
  )
  if (!result.success) throw Error(result.error.message)
  await owner.flush()
  const store = new WebAffairStore(join(base, 'affairs.json'))
  const snapshot = await store.load()
  const saved = snapshot.affairs[0]
  saved.articlePublishing!.execution.status = 'result-unknown'
  saved.articlePublishing!.publication.status = 'result-unknown'
  await store.save(
    { ...snapshot, revision: snapshot.revision + 1 },
    { changedAffairIds: [saved.id] },
  )
  const restarted = service()
  await restarted.owner.load()
  try {
    await expect(
      restarted.api.startTask({ workspaceRef, affairId: saved.id }, workspaceId),
    ).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('只读') },
    })
    await expect(
      restarted.owner.acquireArticlePublishingAttempt(
        saved.id,
        workspaceId,
        undefined,
        saved.updatedAt,
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('只读') },
    })
    const scope = { workspaceRef, affairId: saved.id }
    const input = {
      workspaceRef,
      accountId,
      submission,
      markdownPath: markdown,
      fields: saved.articlePublishing!.fields,
    }
    for (const command of [
      restarted.owner.startAttempt(
        { ...scope, nodeId: saved.flow.nodes[0].id, accountId },
        workspaceId,
      ),
      restarted.owner.updateNode(
        { ...scope, nodeId: saved.flow.nodes[0].id, status: 'completed', resultNote: '绕过' },
        workspaceId,
      ),
      restarted.owner.reviseFlow(
        { ...scope, expectedVersion: saved.flow.version, nodes: [], edges: [] },
        workspaceId,
      ),
      restarted.api.createTask({ ...input, submission: undefined }, workspaceId),
      restarted.api.createTask({ ...input, reviseDraftFromAffairId: saved.id }, workspaceId),
      restarted.api.startTask(
        {
          ...scope,
          csdnRetry: {
            previousEffectKey: 'old',
            observedGeneration: 1,
            acceptPossibleDuplicate: true,
          },
        },
        workspaceId,
      ),
    ])
      await expect(command).resolves.toMatchObject({ success: false })
    expect(restarted.confirmSubmission).not.toHaveBeenCalled()
    expect(restarted.owner.getProjectSnapshot(workspaceId)).toMatchObject({
      data: { affairs: [{ attempts: [] }] },
    })
  } finally {
    await restarted.owner.flush()
  }
})

it('compares the reviewed source hash on save, after native confirmation, and on a later start even for identical size and timestamp', async () => {
  const { owner, api, workspaceRef, confirmSubmission } = service()
  await owner.load()
  try {
    const submission = (await inspectManuscript(root, workspaceId, folder, 'csdn')).ref
    const input = {
      workspaceRef,
      submission,
      accountId,
      markdownPath: markdown,
      fields: { title: '测试投稿', summary: '', category: '', tags: [] },
    }
    const write = async (text: string) => {
      await writeFile(markdown, text)
      await utimes(markdown, 1735000000, 1735000000)
    }
    await write('手写正文甲')
    const preview = await api.inspectSource(
      { workspaceRef, submission, markdownPath: markdown },
      workspaceId,
    )
    if (!preview.success) throw Error(preview.error.message)
    const expectedSourceHash = preview.data.source.hash
    expect(expectedSourceHash).toMatch(/^[a-f0-9]{64}$/u)
    await write('手写正文乙')
    expect(await api.createTask({ ...input, expectedSourceHash }, workspaceId)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('原稿已变化') },
    })
    await write('手写正文甲')
    expect((await api.createTask(input, workspaceId, () => false)).success).toBe(false)
    const created = await api.createTask({ ...input, expectedSourceHash }, workspaceId)
    if (!created.success) throw Error(created.error.message)
    const start = { workspaceRef, affairId: created.data.id }
    expect(created.data.articlePublishing?.source.hash).toBe(expectedSourceHash)
    expect((await api.createTask({ ...input, submission: undefined }, workspaceId)).success).toBe(
      false,
    )
    confirmSubmission.mockImplementationOnce(async () => {
      await write('手写正文丙')
      return true
    })
    expect(await api.startTask(start, workspaceId)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('授权期间') },
    })
    expect(await api.startTask(start, workspaceId)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('已变化') },
    })
    expect(confirmSubmission).toHaveBeenCalledOnce()
    expect(owner.getProjectSnapshot(workspaceId)).toMatchObject({
      data: { affairs: [{ attempts: [] }] },
    })
  } finally {
    await owner.flush()
  }
})

it.each([
  '公司预填与无绑定旧记录',
  '宣发旧记录',
  '缺少确认依赖',
  '改稿',
  '换图',
  '切换项目',
  '事务更新',
] as const)('公开启动失败时不创建 Attempt · %s', async (scenario) => {
  const { owner, api, workspaceRef, confirmSubmission } = service()
  await owner.load()
  try {
    await writeFile(markdown, '# 测试投稿\n![图](配图/截图.png)')
    const saved = await api.createTask(
      {
        workspaceRef,
        accountId,
        markdownPath: markdown,
        fields: { title: '测试投稿', summary: '', category: '', tags: [] },
      },
      workspaceId,
    )
    if (!saved.success) throw Error(saved.error.message)
    const affairId = saved.data.id
    let current = true
    confirmSubmission.mockImplementationOnce(async () => {
      if (scenario === '改稿') await writeFile(markdown, '改稿')
      else if (scenario === '换图') await writeFile(join(folder, '配图', '截图.png'), 'changed')
      else if (scenario === '切换项目') current = false
      else if (scenario === '事务更新') {
        const updated = await owner.updateNode(
          {
            workspaceRef,
            affairId,
            nodeId: saved.data.flow.nodes[0].id,
            status: 'cancelled',
            resultNote: '取消投稿',
          },
          workspaceId,
        )
        if (!updated.success) throw Error(updated.error.message)
      } else return false
      return true
    })
    const launcher =
      scenario === '缺少确认依赖'
        ? new ArticlePublishingService(new FileService({ getActiveWorkspace: () => root }), owner)
        : api
    const input = {
      workspaceRef,
      affairId,
      ...(scenario === '宣发旧记录' && { fromPromotion: true as const }),
    }
    const result = await launcher.startTask(input, workspaceId, () => current)
    expect(result).toMatchObject({
      success: false,
      error: {
        message: expect.stringContaining(
          scenario === '切换项目'
            ? '项目已切换'
            : scenario === '改稿' || scenario === '换图'
              ? '授权期间'
              : scenario === '事务更新'
                ? '投稿已变化'
                : '未授权',
        ),
      },
    })
    expect(confirmSubmission).toHaveBeenCalledTimes(scenario === '缺少确认依赖' ? 0 : 1)
    expect(owner.getProjectSnapshot(workspaceId)).toMatchObject({
      data: { affairs: [{ attempts: [] }] },
    })
  } finally {
    await owner.flush()
  }
})
