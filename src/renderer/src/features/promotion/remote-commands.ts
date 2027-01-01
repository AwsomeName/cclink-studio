import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import {
  applyChange,
  emptyTopicPlan,
  type TopicPlan,
  topicCommand,
  topicPlanSchema,
  type TopicCommand,
  type TopicResult,
} from '@shared/promotion-topics'
import {
  ASSET_LIBRARY,
  assetKind,
  FEATURE_DOCUMENT,
  ASSET_METADATA,
  assetMetadataSchema,
  featureTemplate,
  promotionAssetsInputSchema,
  type PromotionAssetsInput,
  type PromotionAssetsResult,
} from '@shared/promotion-assets'
import {
  manuscriptPath,
  initialOutline,
  writingFolder,
  writingFiles,
  writingIndexSchema,
  writingInputSchema,
  type WritingResult,
  type WritingCommand,
  type WritingTarget,
} from '@shared/promotion-writing'
import { indexPath, planPath, generationBase } from '@shared/promotion-remote'
import { textDigest as digest } from '@shared/project-remote-read'
import { remoteSource } from './remote-data'
import { captureRemoteIntent } from '../remote-session/remote-session-command'
import { runRemote } from './remote-operation'
const hash = async (text: string | null) => (text === null ? null : digest(text))
const file = async (path: string, old: string | null, content: unknown) => ({
  path,
  oldSHA256: await hash(old),
  content,
})
// JSON indexes stay on the host. Only the changed fields cross the message channel.
const patch = async (path: string, old: string | null, changes: object) => ({
  path,
  oldSHA256: await hash(old),
  ...(old === null && {
    init:
      path === planPath
        ? emptyTopicPlan()
        : path === indexPath
          ? { version: 1, topics: [], drafts: [] }
          : { version: 1, outdated: [] },
  }),
  ...changes,
})
function scheduleChange(
  cmd: Exclude<TopicCommand, { type: 'settings' | 'read' | 'generate' }>,
  next: TopicPlan,
) {
  switch (cmd.type) {
    case 'create':
      return { append: { scheduled: next.scheduled.at(-1) } }
    case 'skip':
      return { remove: { candidates: { id: cmd.id } } }
    case 'adopt':
      return {
        remove: { candidates: { id: cmd.id } },
        append: { scheduled: next.scheduled.at(-1) },
      }
    case 'remove':
      return { remove: { scheduled: { id: cmd.id } }, set: { draftTopicId: next.draftTopicId } }
    case 'handoff':
      return {
        update: { scheduled: { where: { id: cmd.id }, set: { status: 'handed' } } },
        set: { draftTopicId: cmd.id },
      }
    case 'edit':
      return {
        update: {
          scheduled: { where: { id: cmd.id }, set: { date: cmd.date, platforms: cmd.platforms } },
        },
      }
  }
}
const proof = async (path: string, value: unknown, old: string | null) => ({
  original: await hash(old),
  path,
  hash: await digest(typeof value === 'string' ? value : JSON.stringify(value)),
})

export async function remoteTopics(
  ref: RemoteWorkspaceRef,
  command: TopicCommand,
): Promise<TopicResult> {
  const cmd = topicCommand.parse(command)
  const source = remoteSource(ref)
  const { raw, plan, today, features, assetNotice } = await source.topics()
  if (cmd.type === 'read')
    return {
      ok: true,
      data: {
        ...plan,
        today,
        features,
        assetNotice,
        scheduleNotice: '远程项目暂不支持每日调度，可手动出题。',
      },
    }
  if (cmd.type === 'settings') throw Error('远程项目暂不支持每日调度')
  const expired = plan.lastGeneratedDate !== today
  if (cmd.type === 'generate') {
    const feature = cmd.feature
    if (feature && !features.some((f) => f.name === feature)) throw Error('功能目录已变化')
    const base = generationBase(
      { ...plan, lastGeneratedDate: today, lastSource: 'manual', generation: plan.generation + 1 },
      feature,
    )
    const request =
      '基于项目 README、近期变更及宣发素材库，手动出题。先应用下列增量，再填写 summary 并在末尾追加 1 至 5 条不与排期重复的 candidates。每条严格为 {id:新UUID,title:标题,angle:切入角度,reason:依据,feature:功能目录名或null,platforms:从知乎、小红书、掘金、B站、公众号选取的非空字符串数组}。' +
      (feature ? '本次仅为该功能出题：' + JSON.stringify(feature) : '') +
      JSON.stringify(
        await patch(planPath, raw, {
          set: { lastGeneratedDate: today, lastSource: 'manual', generation: base.generation },
          remove: { candidates: feature && !expired ? { feature } : {} },
        }),
      )
    await runRemote(
      ref,
      '选题',
      request,
      [
        {
          ...(await proof(planPath, base, raw)),
          generation: { feature },
        },
      ],
      source.check,
    )
  } else {
    applyChange(plan, cmd, today, () => crypto.randomUUID())
    const next = topicPlanSchema.parse(plan)
    await runRemote(
      ref,
      '选题',
      '更新选题与排期：' +
        JSON.stringify(
          await patch(planPath, raw, {
            ...(expired && { remove: { candidates: {} } }),
            ...scheduleChange(cmd, next),
            ...(expired &&
              cmd.type === 'remove' && { remove: { candidates: {}, scheduled: { id: cmd.id } } }),
          }),
        ),
      [await proof(planPath, next, raw)],
      source.check,
    )
  }
  return remoteTopics(ref, { type: 'read' })
}

export async function remoteAssets(
  ref: RemoteWorkspaceRef,
  command: PromotionAssetsInput['command'],
): Promise<PromotionAssetsResult> {
  const { command: cmd } = promotionAssetsInputSchema.parse({ workspacePath: ref.path, command })
  const source = remoteSource(ref)
  if (cmd.action === 'scan') {
    const { library, warnings } = await source.assets(cmd)
    return { success: true, library, warnings }
  }
  if (cmd.action === 'import') throw Error('暂不支持上传本机素材')
  // The expanded local schema must not broaden the existing remote command set.
  if (
    !cmd.folder ||
    (cmd.action === 'save' && cmd.name && cmd.name !== FEATURE_DOCUMENT) ||
    ((cmd.action === 'trash' || cmd.action === 'mark') && !assetKind(cmd.name))
  )
    throw Error('远程素材库只读')
  const dir = ASSET_LIBRARY + '/' + cmd.folder
  const write = async (path: string, raw: string | null, value: unknown) =>
    runRemote(
      ref,
      '素材库',
      '仅将 content 写入文件（字符串原样写入，对象写为 JSON）：' +
        JSON.stringify(await file(path, raw, value)),
      [await proof(path, value, raw)],
      source.check,
    )
  if (cmd.action === 'save' || cmd.action === 'create') {
    const path = dir + '/' + FEATURE_DOCUMENT
    const old = await source.files.optional(path)
    if ((await hash(old)) !== (cmd.action === 'save' ? cmd.expectedHash : null))
      throw Error('说明文件已变化，请刷新')
    await write(path, old, cmd.action === 'save' ? cmd.content : featureTemplate(cmd.folder))
  } else {
    const media = dir + '/' + cmd.name
    const revision = await source.assetVersion(cmd.folder, cmd.name, cmd.revision)
    if (cmd.action === 'trash') {
      if (!window.confirm('将 ' + media + ' 移到远程回收站？')) throw Error('已取消删除')
      await runRemote(
        ref,
        '素材库',
        '仅将下列文件移入回收站，不可用则停止：' +
          JSON.stringify({ path: media, oldSHA256: revision }),
        [{ path: media, original: revision, hash: null }],
        source.check,
      )
    } else {
      const path = dir + '/' + ASSET_METADATA
      const raw = await source.files.optional(path)
      const outdated =
        raw === null
          ? []
          : assetMetadataSchema
              .parse(JSON.parse(raw))
              .outdated.filter((row) => row.name !== cmd.name)
      if (cmd.outdated) outdated.push({ name: cmd.name, revision })
      const delta = await patch(path, raw, {
        remove: { outdated: { name: cmd.name } },
        ...(cmd.outdated && { append: { outdated: { name: cmd.name, revision } } }),
      })
      await runRemote(
        ref,
        '素材库',
        '先核验只读素材：' +
          JSON.stringify({ path: media, oldSHA256: revision }) +
          '。更新标记：' +
          JSON.stringify(delta),
        [
          await proof(path, { version: 1, outdated }, raw),
          { path: media, original: revision, hash: revision, binary: true },
        ],
        source.check,
      )
    }
  }
  return { success: true, warnings: [] }
}

export async function remoteWriting(
  ref: RemoteWorkspaceRef,
  command: WritingCommand,
  insert?: { mode: 'body' | 'outline'; content: string; expectedHash: string },
): Promise<WritingResult> {
  const { command: cmd } = writingInputSchema.parse({ workspacePath: ref.path, command })
  const source = remoteSource(ref)
  const canReveal = captureRemoteIntent(ref)
  const target = 'target' in cmd ? cmd.target : undefined
  const { stored, raw, index, topicId, warning, packet } = await source.writing(
    target,
    cmd.action === 'open',
  )
  if (cmd.action === 'scan' || cmd.action === 'open')
    return { success: true, index, topicId, warning, packet, target }
  const persist = async (delta: object, draft?: WritingTarget, outline?: string) => {
    const next = writingIndexSchema.parse(stored)
    const changes: object[] = [await patch(indexPath, raw, delta)]
    const proofs = [await proof(indexPath, next, raw)]
    const checks = []
    if (draft && !outline && packet) {
      for (const mode of ['body', 'outline'] as const) {
        const path = manuscriptPath(draft) + '/' + writingFiles[mode]
        checks.push({ path, oldSHA256: packet[mode].hash })
        proofs.push({ path, original: packet[mode].hash, hash: packet[mode].hash })
      }
    }
    if (draft && outline) {
      for (const [name, value] of [
        [writingFiles.outline, outline],
        [writingFiles.body, ''],
      ]) {
        const path = manuscriptPath(draft) + '/' + name
        changes.push(await file(path, null, value))
        proofs.push(await proof(path, value, null))
      }
    }
    await runRemote(
      ref,
      draft ? manuscriptPath(draft) : '写稿',
      (checks.length ? '先核对以下只读文件，不得改动：' + JSON.stringify(checks) : '') +
        '按清单写入，content 原样写入（含末尾换行，空字符串创建空文件），索引增量最后写入。' +
        JSON.stringify(changes),
      proofs,
      source.check,
      canReveal,
    )
  }
  if (cmd.action === 'createTopic') {
    const id = 'local:' + crypto.randomUUID()
    stored.topics.push({ id, title: cmd.title, featureFolder: cmd.featureFolder, scheduled: false })
    await persist({ append: { topics: stored.topics.at(-1) } })
    return { success: true, index: (await source.writing()).index, topicId: id }
  }
  if (cmd.action === 'create') {
    const topic = index.topics.find((t) => t.id === cmd.topicId)
    if (!topic) throw Error('主题已变化')
    const existing = index.drafts.find(
      (d) => d.topicId === cmd.topicId && d.platformId === cmd.platformId,
    )
    const draft = {
      folder: existing?.folder ?? writingFolder(topic, crypto.randomUUID()),
      platformId: cmd.platformId,
    }
    if (!existing) {
      const known = stored.topics.findIndex((t) => t.id === topic.id)
      if (known === -1) stored.topics.push(topic)
      else stored.topics[known] = topic
      stored.drafts.push({ ...draft, topicId: topic.id })
      await persist(
        {
          ...(known !== -1 && { update: { topics: { where: { id: topic.id }, replace: topic } } }),
          append: { ...(known === -1 && { topics: topic }), drafts: stored.drafts.at(-1) },
        },
        draft,
        initialOutline(topic),
      )
    }
    return remoteWriting(ref, { action: 'open', target: draft })
  }
  if (!target || !packet) throw Error('未找到稿件')
  const dir = manuscriptPath(target)
  const draft = stored.drafts.find((d) => manuscriptPath(d) === dir)!
  if (cmd.action === 'finalize') {
    if (
      !packet.body.content.trim() ||
      cmd.expected.body !== packet.body.hash ||
      cmd.expected.outline !== packet.outline.hash
    )
      throw Error('稿件已变化或正文为空，请刷新')
    draft.final = cmd.expected
    await persist({ update: { drafts: { where: target, set: { final: cmd.expected } } } }, target)
  } else {
    const edit = cmd.action === 'save' ? cmd : insert
    if (!edit || edit.expectedHash !== packet[edit.mode].hash) throw Error('稿件已变化，请刷新')
    const path = dir + '/' + writingFiles[edit.mode]
    const changes: object[] = [await file(path, packet[edit.mode].content, edit.content)]
    const proofs: Array<import('@shared/ipc/project-change').ChangeFile> = [
      await proof(path, edit.content, packet[edit.mode].content),
    ]
    let copy = ''
    if (cmd.action === 'insert') {
      const from = [ASSET_LIBRARY, cmd.featureFolder, cmd.name].join('/')
      const to = dir + '/' + cmd.name
      if (packet.files.includes(cmd.name)) throw Error('稿件目录已有同名素材，请核对')
      if (index.topics.find((t) => t.id === draft.topicId)?.featureFolder !== cmd.featureFolder)
        throw Error('关联功能已变化')
      const revision = await source.assetVersion(cmd.featureFolder, cmd.name, cmd.revision)
      copy =
        '先核验源文件 SHA256 并复制到不存在的目标：' +
        JSON.stringify({ from, to, sha256: revision })
      proofs.push({ path: to, original: null, hash: revision, binary: true })
    }
    if (draft.final) {
      delete draft.final
      changes.push(
        await patch(indexPath, raw, { update: { drafts: { where: target, unset: ['final'] } } }),
      )
      proofs.push(await proof(indexPath, stored, raw))
    }
    await runRemote(
      ref,
      dir,
      copy + '按清单写入，content 原样写入，最后应用索引增量：' + JSON.stringify(changes),
      proofs,
      source.check,
      canReveal,
    )
  }
  const result = await source.writing(target)
  if (
    cmd.action === 'finalize' &&
    !result.index.drafts.find((d) => manuscriptPath(d) === dir)?.final
  )
    throw Error('定稿时原稿已更新')
  return { success: true, index: result.index, packet: result.packet, target }
}
