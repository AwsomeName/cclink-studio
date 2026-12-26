import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FileService } from '../fs/file-service'
import { affairSubdirs, identityText, parseIdentity } from './project-affair-files'

/** A one-way import, called under both the old journal and project document queues. */
export interface LegacyAffair {
  path: string
  id: string
  revision: number
  version: number
  title: string
  goal: string
  scope?: string
  output?: string
  outcomes?: { text: string; required: boolean }[]
  hashes: Record<string, string>
  journalHash: string
  check: () => Promise<void>
}
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
async function exists(path: string) {
  return lstat(path).catch((e) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
}
async function read(path: string) {
  const file = await open(path, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024)
      throw Error('迁移需要独立普通文件，单份不超过 16 MB')
    return await file.readFile()
  } finally {
    await file.close()
  }
}
// Check every entry including user additions. Never follow links or accept paths from the journal.
async function inventory(dir: string, copy?: string) {
  const result = new Map<string, string>()
  let bytes = 0
  async function visit(relative: string) {
    const path = join(dir, relative)
    if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path)
      throw Error('交办目录位置已改变')
    if (copy) await mkdir(join(copy, relative), { mode: 0o700 })
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (result.size >= 2000 || relative.split('/').length > 32)
        throw Error('交办目录过大，请先核对')
      const name = relative ? relative + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        result.set(name, 'dir')
        await visit(name)
        continue
      }
      if (!entry.isFile()) throw Error('交办目录中包含链接或特殊文件，已停止迁移')
      const data = await read(join(dir, name))
      bytes += data.length
      if (bytes > 128 * 1024 * 1024) throw Error('交办目录超过 128 MB，请先核对')
      if (copy) await writeFile(join(copy, name), data, { flag: 'wx', mode: 0o600 })
      result.set(name, sha(data))
    }
  }
  await visit('')
  return result
}
function verify(actual: Map<string, string>, expected: Map<string, string>) {
  if (actual.size !== expected.size) throw Error('迁移期间文件清单发生变化')
  for (const [key, value] of expected)
    if (actual.get(key) !== value) throw Error('文件内容有变化，未切换写入者：' + key)
}
const single = (value: string) => value.replace(/[\r\n]+/g, ' ')
export async function migrateLegacyAffair(files: FileService, source: LegacyAffair) {
  const { id, path, revision, title, goal } = source
  const backup = join(dirname(path), '.原交办-' + id + '-r' + revision)
  await files.assertWritableTarget(path)
  await files.assertWritableTarget(backup)
  const live = await inventory(path)
  const resume = !!(await exists(backup))
  const original = resume ? await inventory(backup) : live
  if (
    original.get('.owner.json') !== source.journalHash ||
    original.has('.owner.pending.json') ||
    !source.hashes['事务.md'] ||
    !source.hashes['工作记录.md']
  )
    throw Error('旧记录不一致，请先核对待保存操作')
  for (const [name, hash] of Object.entries(source.hashes)) {
    if (original.get(name) !== hash) throw Error('旧文件已变更，请核对后迁移：' + name)
  }
  const refs = [...original.keys()]
    .filter((name) => /^(资料|交付物)\//.test(name) && original.get(name) !== 'dir')
    .sort()
  const oldLog = (await read(join(resume ? backup : path, '工作记录.md'))).toString('utf8')
  const identity = identityText(id, title, goal)
  const parsed = parseIdentity(identity)
  if (parsed.id !== id || parsed.title !== title || parsed.goal !== goal)
    throw Error('旧交办身份无法无损转换')
  const plan =
    [
      '# ' + title,
      '## 目标',
      single(goal),
      '## 范围',
      single(source.scope ?? '请补充范围'),
      '## 验收清单',
      [
        '- [ ] ' + single(source.output ?? '请补充交付要求'),
        ...(source.outcomes ?? []).map(
          (o) => '- [ ] ' + (o.required ? '必需 · ' : '可选 · ') + single(o.text),
        ),
      ].join('\n'),
      '## 执行计划',
      '1. 根据已确认的证据核对目标与交付要求',
      '## 迁移说明',
      '旧资料和交付物保留在原路径。请将允许重新分析的原文放入证据目录，核对方案后再推进。',
      ...(original.has('事务配置.md') ? ['[原事务配置](事务配置.md)'] : []),
      ...refs.map((name) => '[' + name + '](' + encodeURI(name) + ')'),
    ].join('\n\n') + '\n'
  const history =
    '# 工作记录\n\n- 迁自旧交办 v' +
    source.version +
    ' · 修订 ' +
    revision +
    ' · ' +
    id +
    '\n- 原件备份 ../.原交办-' +
    id +
    '-r' +
    revision +
    '\n- 未继承原执行权限和审批。\n\n' +
    oldLog
      .replaceAll('[推进凭据]', '［推进凭据］')
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n') +
    '\n'
  const documents = new Map([
    ['方案.md', plan],
    ['记录.md', history],
    ['进度.md', '# 进度\n\n已迁入项目 · 等待本人核对方案和资料\n'],
    ['事务.md', identity],
  ])
  if (plan.length > 40000 || Buffer.byteLength(history) > 512 * 1024)
    throw Error('历史记录或方案超过当前交办文档上限')
  const expected = new Map(original)
  for (const dir of affairSubdirs) {
    if (original.has(dir)) throw Error('旧目录存在同名内容，已保留：' + dir)
    if (live.get(dir) === 'dir') expected.set(dir, 'dir')
  }
  for (const [name, text] of documents) {
    if (name !== '事务.md' && original.has(name)) throw Error('旧目录存在同名内容，已保留：' + name)
    if (live.get(name) === sha(text)) expected.set(name, sha(text))
  }
  verify(live, expected)
  if (!resume) {
    const stage = backup + '.' + randomUUID()
    try {
      verify(await inventory(path, stage), original)
      verify(await inventory(stage), original)
      await files.rename(stage, backup)
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
  await source.check()
  for (const dir of affairSubdirs) {
    if (!expected.has(dir)) await files.mkdir(join(path, dir))
    expected.set(dir, 'dir')
  }
  for (const [name, text] of documents) {
    const file = join(path, name)
    if (expected.get(name) !== sha(text)) {
      const prior = name === '事务.md' ? await files.readTextDocument(file) : null
      if (prior && sha(prior.content) !== original.get(name)) throw Error('原事务发生变化')
      if ((await files.saveTaskMarkdown(file, text, prior?.hash ?? null)).status !== 'saved')
        throw Error('文档已变化，未覆盖：' + name)
    }
    expected.set(name, sha(text))
    if ((await files.readTextDocument(file)).content !== text)
      throw Error('迁移回读不一致：' + name)
  }
  verify(await inventory(backup), original)
  verify(await inventory(path), expected)
  await source.check()
  // Only this rename relinquishes the old writer. The backup remains outside both visible scans.
  await files.rename(join(path, '.owner.json'), join(backup, '.已切换.json'))
  return join(path, '事务.md')
}
