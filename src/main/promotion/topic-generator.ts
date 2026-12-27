import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import type { TopicCandidate, TopicFeature, TopicPlatform } from '../../shared/promotion-topics'
import { ASSET_LIBRARY } from '../../shared/promotion-assets'
import type { FileService } from '../fs/file-service'
import { readPromotionAssetSummaries } from '../fs/promotion-assets'
import { resolveSafeFile } from '../fs/product-fs-guard'
import type { GitExecutor } from '../git-backup/git-executor'

export async function readTopicFeatures(fs: FileService, root: string, assertCurrent: () => void) {
  let features: TopicFeature[] = []
  let assetNotice: string | undefined
  try {
    const { summaries, exists, warnings } = await readPromotionAssetSummaries(
      fs,
      root,
      assertCurrent,
    )
    features = summaries.map((item) => ({
      ...item,
      count: item.available.image + item.available.gif + item.available.video,
    }))
    features.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
    if (!exists) assetNotice = '未找到宣发素材库/，仍可按项目变更或 README 出题。'
    else if (warnings.length) assetNotice = '部分功能目录或素材不可读，已跳过。'
    else if (!features.length) assetNotice = '宣发素材库/ 下暂无核心功能目录。'
    else if (features.some((f) => f.metadataError))
      assetNotice = '部分功能的过期状态未知，已跳过这些功能的素材。'
  } catch {
    assetNotice = '宣发素材库/ 不可读或为链接，已跳过。'
  }
  return { features, assetNotice }
}

async function readHeadings(root: string) {
  for (const name of ['README.md', 'readme.md', 'README']) {
    const path = await resolveSafeFile(root, [], name, false)
    if (!path) continue
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null)
    if (!file) continue
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(32768))
      const lines = buffer
        .toString('utf8', 0, bytesRead)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !/^(<|!|\[|```|---)/.test(s))
      const headings = lines.filter((s) => /^#{1,3}\s/.test(s))
      return (headings.length ? headings : lines)
        .slice(0, 8)
        .map((s) => s.replace(/^#+\s*/, '').slice(0, 80))
    } finally {
      await file.close()
    }
  }
  return []
}

async function recentChanges(root: string, git: Pick<GitExecutor, 'run'>) {
  // Never let Git discover an enclosing repository for a nested, non-Git project.
  const entry = await lstat(join(root, '.git'))
  if (!entry.isDirectory() && !entry.isFile()) return []
  const top = await git.run(root, ['rev-parse', '--show-toplevel'])
  if (top.stdout.trim() !== root) return []
  const result = await git.run(root, [
    '--no-pager',
    'log',
    '--no-show-signature',
    '--no-notes',
    '-5',
    '--format=%s',
    '--',
    '.',
  ])
  return result.stdout
    .split(/\r?\n/)
    .map((s) => s.trim().slice(0, 100))
    .filter(Boolean)
}

type Sources = { features: TopicFeature[]; changes: string[]; headings: string[] }
export async function readTopicSources(
  root: string,
  features: TopicFeature[],
  git: Pick<GitExecutor, 'run'>,
): Promise<Sources> {
  const [changes, headings] = await Promise.all([
    recentChanges(root, git).catch(() => []),
    readHeadings(root).catch(() => []),
  ])
  return { features, changes, headings }
}

const angles: [string, string, TopicPlatform[]][] = [
  [
    '第一次使用，先做哪三步？',
    '从一个最小任务开始，逐步演示入口、操作和可核对的结果。',
    ['小红书', 'B站'],
  ],
  ['哪些场景值得用？', '对照两种真实需求，说明适用条件、限制和取舍。', ['知乎', '公众号']],
  ['遇到问题时怎么排查？', '选一个可复现的问题，记录检查顺序、原因和恢复方法。', ['掘金', '知乎']],
  [
    '怎样把一次操作讲清楚？',
    '以操作前后的差异为线索，挑选关键画面并标出容易漏掉的步骤。',
    ['B站', '公众号'],
  ],
  [
    '从需求到验证，如何判断是否好用？',
    '用实际工作流程设定验收条件，展示如何验证，保留尚未确认的部分。',
    ['掘金', '公众号'],
  ],
]

const updateAngles: typeof angles = [
  [
    '这次改动对谁有用？',
    '把提交说明还原为一个用户任务，核实受影响的场景和适用版本。',
    ['公众号', '知乎'],
  ],
  ['更新前后有什么不同？', '用同样的输入对照两个版本，展示操作路径和结果差异。', ['B站', '小红书']],
  [
    '如何验证这次改动？',
    '从提交记录提取检查点，设计最小复现步骤，给出验证方法。',
    ['掘金', '知乎'],
  ],
  [
    '老用户需要调整哪些操作？',
    '核对原有入口和默认设置，整理升级时需要注意的变化。',
    ['公众号', '小红书'],
  ],
  [
    '它解决了什么问题？',
    '回看改动前的实际困难，结合提交记录确认解决范围与遗留限制。',
    ['知乎', '掘金'],
  ],
]

/** A local rule generator. All cited facts come from this workspace; angles are suggestions. */
export function generateTopics(
  { features, changes, headings }: Sources,
  today: string,
  generation: number,
  planned: string[],
) {
  const seed = Date.parse(today) / 86400000 + generation
  const sources: { subject: string; reason: string; feature: string | null; change?: boolean }[] =
    []
  for (let i = 0; i < Math.min(5, features.length); i++) {
    const { name, count, metadataError } = features[(i + generation) % features.length]
    const related = changes.find((change) => change.includes(name))
    sources.push({
      subject: name.slice(0, 80),
      feature: name,
      reason: `${ASSET_LIBRARY}/${name}/ · ${metadataError ? '素材状态待核对，未使用素材' : count + ' 份可用素材'}${related ? ' · 近期提交「' + related + '」' : ''}`,
    })
  }
  for (const [label, values] of [
    ['近期提交', changes],
    ['README', headings],
  ] as const) {
    if (!values.length) continue
    const subject = values[generation % values.length]
    const match = features.find((item) => subject.includes(item.name))
    sources.splice(Math.min(sources.length, label === '近期提交' ? 2 : 3), 0, {
      subject: `「${subject}」`,
      change: label === '近期提交',
      reason: `${label} · ${subject}`,
      feature: match?.name ?? null,
    })
  }
  const candidates: TopicCandidate[] = []
  const used = new Set(planned)
  const target = Math.min(5, Math.max(3, sources.length))
  for (let i = 0; i < sources.length * angles.length && candidates.length < target; i++) {
    const { subject, reason, feature, change } = sources[i % sources.length]
    const options = change ? updateAngles : angles
    const [question, angle, platforms] =
      options[(seed + (i % sources.length) + Math.floor(i / sources.length)) % options.length]
    const title = `${subject}：${question}`
    if (used.has(title)) continue
    used.add(title)
    candidates.push({ id: randomUUID(), title, angle, feature, reason, platforms })
  }
  const summary = [
    `${features.length} 个功能目录`,
    changes.length ? `${changes.length} 条近期提交` : '无可读提交',
    headings.length ? '已读取 README' : '无可读 README',
    !sources.length
      ? '请添加功能目录、README 或手动新建主题'
      : candidates.length
        ? `生成 ${candidates.length} 条`
        : '相关选题已排期',
  ].join(' · ')
  return { candidates, summary }
}
