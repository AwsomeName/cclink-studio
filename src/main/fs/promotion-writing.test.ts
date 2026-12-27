import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fsIpcContracts } from '../../shared/ipc/fs-contract'
import { ASSET_LIBRARY } from '../../shared/promotion-assets'
import {
  manuscriptPath,
  writingFiles,
  writingResultSchema,
  parseOutline,
  outlineMarkdown,
  bodyFramework,
  mediaLink,
  type WritingCommand,
} from '../../shared/promotion-writing'
import { FileService } from './file-service'
import { runPromotionWriting } from './promotion-writing'

vi.mock('electron', () => ({ shell: {} }))
let temp: string, root: string, fs: FileService
const featureFolder = '01-演示'
beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'studio-writing-')))
  root = join(temp, 'project')
  await mkdir(root)
  fs = new FileService({ getActiveWorkspace: () => root })
})
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})
function run(command: WritingCommand, workspacePath = root) {
  return fs.withAccess({ rendererId: 7 }, () =>
    runPromotionWriting(fs, { workspacePath, command }, () => {}),
  )
}
async function ok(command: WritingCommand) {
  const result = writingResultSchema.parse(await run(command))
  if (!result.success) throw Error(result.error.message)
  return result
}
async function create() {
  const topic = await ok({ action: 'createTopic', title: '从 / 零开始：实测', featureFolder })
  const topicId = topic.topicId!
  const result = await ok({ action: 'create', topicId, platformId: 'zhihu' })
  const target = result.target!
  return { topicId, packet: result.packet!, target, dir: join(root, manuscriptPath(target)) }
}
it('reads scheduled rows without changing S02, keeps temporary topics and creates one folder per platform', async () => {
  await mkdir(join(root, '宣发'))
  const path = join(root, '宣发', '选题与排期.json')
  const plan = JSON.stringify({
    scheduledTopics: [
      { id: 'a', title: '已排期', angle: '开发者', featureId: featureFolder, date: '2026-12-29' },
    ],
  })
  await writeFile(path, plan)
  const { topicId, packet, target, dir } = await create()
  expect((await ok({ action: 'scan' })).index.topics).toHaveLength(2)
  expect(await readFile(path, 'utf8')).toBe(plan)
  const scheduled = await ok({ action: 'create', topicId: 'schedule:a', platformId: 'jike' })
  expect(parseOutline(scheduled.packet!.outline.content)?.angle).toBe('开发者')
  expect(await readFile(join(dir, '正文.md'), 'utf8')).toBe('')
  expect(parseOutline(await readFile(join(dir, '大纲.md'), 'utf8'))?.title).toBe(
    '从 / 零开始：实测',
  )
  const again = await ok({ action: 'create', topicId, platformId: 'zhihu' })
  expect(again.target).toEqual(target)
  expect(again.packet?.conversationId).toBe(packet.conversationId)
  const other = await ok({ action: 'create', topicId, platformId: 'xiaohongshu' })
  expect(other.target).not.toEqual(target)
  expect(other.packet?.conversationId).not.toBe(packet.conversationId)
  const previous = root
  root = join(temp, 'copy')
  await cp(previous, root, { recursive: true })
  expect((await ok({ action: 'open', target })).packet?.conversationId).not.toBe(
    packet.conversationId,
  )
  expect(await run({ action: 'open', target }, previous)).toMatchObject({ success: false })
})

it.each(['outline', 'body'] as const)(
  'protects %s against external changes, read-only replacement and symlinks',
  async (mode) => {
    const { packet, target, dir } = await create()
    const file = join(dir, writingFiles[mode])
    const save = {
      action: 'save',
      target,
      mode,
      expectedHash: packet[mode].hash,
      content: '# 新内容\n',
    } as const
    await chmod(file, 0o444)
    expect(await run(save)).toMatchObject({ success: false, error: { code: 'EACCES' } })
    expect(await readFile(file, 'utf8')).toBe(packet[mode].content)
    await chmod(file, 0o600)
    const updated = await ok(save)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(updated.packet?.[mode].content).toBe(save.content)
    await writeFile(file, '外部修改')
    expect(await run({ ...save, expectedHash: updated.packet![mode].hash })).toMatchObject({
      success: false,
      error: { code: 'CONFLICT' },
    })
    expect(await readFile(file, 'utf8')).toBe('外部修改')
    await rm(file)
    await symlink(join(root, '宣发', '写稿.json'), file)
    expect(await run(save)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('符号链接') },
    })
    await rm(dir, { recursive: true })
    await symlink(temp, dir)
    expect(await run({ action: 'open', target })).toMatchObject({ success: false })
  },
)

it('rejects traversal, unknown folders, linked parents, malformed indexes and stale activation', async () => {
  for (const folder of ['../a', '..', 'a/b', 'a\\b', '.hidden', 'C:bad']) {
    const command = { action: 'open', target: { platformId: 'zhihu', folder } } as const
    expect(() =>
      fsIpcContracts.promotionWriting.parseArgs([{ workspacePath: root, command }]),
    ).toThrow()
    expect(await run(command)).toMatchObject({ success: false })
  }
  expect(
    await run({ action: 'open', target: { platformId: 'zhihu', folder: 'outside' } }),
  ).toMatchObject({ success: false })
  const { topicId } = await create()
  await symlink(temp, join(root, '宣发稿件', '掘金'))
  expect(await run({ action: 'create', platformId: 'juejin', topicId })).toMatchObject({
    success: false,
  })
  await writeFile(join(root, '宣发', '写稿.json'), '{')
  expect(await run({ action: 'createTopic', title: '新主题' })).toMatchObject({ success: false })
  expect(await readFile(join(root, '宣发', '写稿.json'), 'utf8')).toBe('{')
  expect(
    await runPromotionWriting(fs, { workspacePath: root, command: { action: 'scan' } }, () => {
      throw Error('stale')
    }),
  ).toMatchObject({ success: false, error: { message: 'stale' } })
})

it('copies only verified S01 media without replacement, and round-trips structured Markdown with media', async () => {
  const { target, dir, packet } = await create()
  const source = join(root, ASSET_LIBRARY, featureFolder)
  await mkdir(source, { recursive: true })
  const names = ['画面 (1).png', '步骤.gif', '演示.mp4']
  for (const name of names) {
    const path = join(source, name)
    await writeFile(path, 'original')
    const info = await stat(path)
    const revision = [info.size, info.mtimeMs, info.birthtimeMs].join('-')
    const command = { action: 'insert', target, featureFolder, name, revision } as const
    expect(await run({ ...command, revision: 'old' })).toMatchObject({ success: false })
    const inserted = await ok(command)
    expect(inserted.packet?.files).toContain(name)
    expect(await readFile(join(dir, name), 'utf8')).toBe('original')
    expect(await readFile(path, 'utf8')).toBe('original')
    expect((await ok(command)).inserted).not.toBe(name)
    await rm(path)
    await symlink(join(dir, name), path)
    expect(await run(command)).toMatchObject({ success: false })
  }
  const outline = {
    title: '稿件',
    audience: '新手',
    angle: '实测',
    nodes: [{ heading: '尝试', points: '第一行\n\n## 第二行', assets: names }],
  }
  const content = outlineMarkdown(outline)
  expect(parseOutline(content)).toEqual(outline)
  expect(parseOutline(content + '额外内容')).toBeUndefined()
  expect(bodyFramework(outline)).toContain(mediaLink(names[2]))
  const saved = await ok({
    action: 'save',
    target,
    mode: 'outline',
    content,
    expectedHash: packet.outline.hash,
  })
  expect(parseOutline(saved.packet!.outline.content)).toEqual(outline)
})
it('requires the exact saved body and outline for handoff and rechecks final status', async () => {
  const { packet, target, dir } = await create()
  const command = {
    action: 'finalize',
    target,
    expected: { body: packet.body.hash, outline: packet.outline.hash },
  } as const
  expect(await run(command)).toMatchObject({ success: false })
  const saved = await ok({
    action: 'save',
    target,
    mode: 'body',
    content: '# 正文',
    expectedHash: packet.body.hash,
  })
  expect(await run(command)).toMatchObject({ success: false })
  const expected = { ...command.expected, body: saved.packet!.body.hash }
  await ok({ ...command, expected })
  expect((await ok({ action: 'scan' })).index.drafts[0].final).toEqual(expected)
  await writeFile(join(dir, '正文.md'), '已变更')
  expect((await ok({ action: 'scan' })).index.drafts[0].final).toBeUndefined()
})

it('refuses to create an unregistered manuscript when the local index is read-only', async () => {
  const topic = await ok({ action: 'createTopic', title: '本地主题' })
  const path = join(root, '宣发', '写稿.json')
  await chmod(path, 0o444)
  expect(
    await run({ action: 'create', topicId: topic.topicId!, platformId: 'zhihu' }),
  ).toMatchObject({ success: false, error: { code: 'EACCES' } })
  expect(await readdir(root)).toEqual(['宣发'])
  await chmod(path, 0o600)
  await ok({ action: 'create', topicId: topic.topicId!, platformId: 'zhihu' })
  expect((await stat(path)).mode & 0o777).toBe(0o600)
})

it('selects the handed S02 topic and reads its actual feature, date and angle without overriding local drafts', async () => {
  const { topicId } = await create()
  await writeFile(
    join(root, '宣发', '选题与排期.json'),
    JSON.stringify({
      scheduled: [
        { id: 'a', title: '先前主题' },
        {
          id: 'b',
          title: '指定主题',
          date: '2026-12-31',
          angle: '切入角度',
          feature: featureFolder,
          platforms: ['掘金'],
          status: 'handed',
        },
      ],
      draftTopicId: 'b',
    }),
  )
  const scan = await ok({ action: 'scan' })
  expect(scan.topicId).toBe('schedule:b')
  expect(scan.index.topics.find((t) => t.id === scan.topicId)).toMatchObject({
    featureFolder,
    date: '2026-12-31',
    angle: '切入角度',
  })
  expect(scan.index.drafts[0].topicId).toBe(topicId)
  const created = await ok({ action: 'create', topicId: scan.topicId!, platformId: 'juejin' })
  expect(parseOutline(created.packet!.outline.content)?.title).toBe('指定主题')
})

it('detaches a removed schedule without losing drafts or reviving its old date', async () => {
  await mkdir(join(root, '宣发'))
  const path = join(root, '宣发', '选题与排期.json')
  const topic = { id: 'a', title: '演示', date: '2026-12-29' }
  await writeFile(path, JSON.stringify({ scheduled: [topic, { ...topic, id: 'b' }] }))
  const cmd = { action: 'create', topicId: 'schedule:a', platformId: 'zhihu' } as const
  const results = await Promise.all(Array.from({ length: 8 }, () => ok(cmd)))
  const target = results[0].target!
  expect(results.every((r) => r.target?.folder === target.folder)).toBe(true)
  expect(await readdir(join(root, '宣发稿件', '知乎'))).toEqual([target.folder])
  await writeFile(path, JSON.stringify({ scheduled: [{ ...topic, date: '2026-12-30' }] }))
  expect((await ok({ action: 'open', target })).index.topics).toMatchObject([
    { date: '2026-12-30' },
  ])
  await writeFile(path, JSON.stringify({ scheduled: [] }))
  const { index, packet } = await ok({ action: 'open', target })
  expect(index.topics).toEqual([{ id: 'schedule:a', title: '演示', scheduled: false }])
  expect(packet).toEqual(results[0].packet)
  expect((await run({ ...cmd, topicId: 'schedule:b' })).success).toBe(false)
  await writeFile(path, '{"version":1,"scheduled":[{"title":"损坏"}]}')
  const scan = await ok({ action: 'scan' })
  expect(scan.warning).toContain('选题与排期.json')
  expect(scan.index.topics).toEqual(index.topics)
})

it.each(['', '{', '{"version":1,"topics":[]}'])(
  'protects a broken writing index from mutation (%s)',
  async (raw) => {
    const { target, packet, dir } = await create()
    const index = join(root, '宣发', '写稿.json')
    await writeFile(index, raw)
    const result = await run({
      action: 'save',
      mode: 'body',
      content: '不能写入',
      target,
      expectedHash: packet.body.hash,
    })
    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('已保留原文件') },
    })
    expect(await readFile(index, 'utf8')).toBe(raw)
    expect(await readFile(join(dir, '正文.md'), 'utf8')).toBe('')
  },
)

it('rechecks the S01 outdated flag, corruption and deletion before copying the selected version', async () => {
  const { target, dir } = await create()
  const source = join(root, ASSET_LIBRARY, featureFolder)
  await mkdir(source, { recursive: true })
  const name = '演示.png'
  const path = join(source, name)
  const metadata = join(source, '.assets-meta.json')
  await writeFile(path, 'image')
  const info = await stat(path)
  const revision = [info.size, info.mtimeMs, info.birthtimeMs].join('-')
  const command = { action: 'insert', target, featureFolder, name, revision } as const
  await writeFile(metadata, JSON.stringify({ version: 1, outdated: [{ name, revision }] }))
  expect((await run(command)).success).toBe(false)
  expect(await readdir(dir)).not.toContain(name)
  expect((await ok({ ...command, outdated: true })).inserted).toBe(name)
  await writeFile(metadata, '{"version":1}')
  expect((await run(command)).success).toBe(false)
  expect(await readFile(metadata, 'utf8')).toBe('{"version":1}')
  await rm(metadata)
  await rm(path)
  expect((await run(command)).success).toBe(false)
})

it('serializes two saves of the same version without losing the first writer', async () => {
  const { target, packet, dir } = await create()
  const results = await Promise.all(
    ['A', 'B'].map((content) =>
      run({
        action: 'save',
        target,
        mode: 'body',
        expectedHash: packet.body.hash,
        content,
      }),
    ),
  )
  const winner = results.find((result) => result.success)
  expect(results.filter((result) => result.success)).toHaveLength(1)
  expect(results.find((result) => !result.success)).toMatchObject({ error: { code: 'CONFLICT' } })
  expect(await readFile(join(dir, '正文.md'), 'utf8')).toBe(winner?.packet?.body.content)
})
