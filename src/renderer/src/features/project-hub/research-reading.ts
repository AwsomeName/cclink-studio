import { changePath, short, type Research } from './research-model'
import { openChange } from './board-model'

// Only include bounded, relevant excerpts. Do not forward the workspace, CLI
// identity, local directory, arbitrary attachments or the whole snapshot.
export function researchReading(
  r: Research,
  path: string[],
  scope: string,
  file: string,
  references: string[] = [],
) {
  const { data } = r
  const route = path.at(-1) ?? 'home'
  // Keep the original scope across a project → change → report drill-down.
  let index = path.length - 1
  while (
    index > 0 &&
    /^(file|change):/.test(path[index]) &&
    path[index] !== 'file:projects/registry.json'
  )
    index--
  const follow = /^(product|project):/.test(path[index]) ? path[index] : undefined
  const key = scope === 'auto' ? (follow ?? 'all') : scope
  const group = r.groups.find((g) => 'product:' + g.id === key)
  const project = r.projects.find((p) => 'project:' + p.id === key)
  if (key !== 'all' && !group && !project) return { label: '范围已失效，请重新选择', materials: '' }
  const label = short(project?.name ?? group?.name ?? '全公司研发', 80)
  const groups = group ? [group] : project ? [] : r.groups
  const members = project
    ? [project]
    : group
      ? [...new Set([...group.members, ...group.related])]
      : r.projects
  const selected = scope === 'auto' ? (route.startsWith('file:') ? route.slice(5) : file) : ''
  const records: unknown[] = []
  let limit = 18000
  let omitted = 0
  function add(value: unknown) {
    const n = JSON.stringify(value).length + 1
    if (n > limit) {
      omitted++
      return
    }
    records.push(value)
    limit -= n
  }
  function excerpt(path: string, max: number) {
    const text = data.documents[path]
    if (text)
      add({
        文件: path,
        ...(/^(journals|reports)\//.test(path)
          ? { 历史摘录: short(text, max) }
          : { 摘录: short(text, max) }),
      })
  }
  // Explicit references belong to this conversation only. Resolve them again
  // against the snapshot and reserve space for them before automatic excerpts.
  const pins = new Set(
    references.filter((p) => data.files.includes(p) && data.documents[p]).slice(0, 4),
  )
  for (const pin of pins) excerpt(pin, 2400)
  if (selected && !pins.has(selected)) excerpt(selected, 3600)
  for (const g of groups)
    add({
      产品: g.name,
      来源: 'products/' + g.id + '/status.json',
      成员: g.projects,
      摘要: short(g.summary, 200),
      日期: g.updated,
      核实日期: g.status.reviewed ?? null,
      阶段: g.status.reviewed ? g.stage : '待核实',
      进展: short(g.featureProgress, 300),
      下一步: short(g.next ?? '', 220),
      历史日记: g.logs[0]?.path,
      资料: g.research,
    })
  for (const p of members) {
    const c = p.commits[0]
    add({
      项目: p.id,
      名称: p.name,
      来源: p.source ?? (p.status ? 'projects/' + p.id + '/status.json' : 'projects/registry.json'),
      职责: short(p.scope, 180),
      摘要: short(p.summary ?? '待确认', 240),
      阶段: p.status?.reviewed ? p.stage : '待核实',
      核实日期: p.status?.reviewed ?? null,
      归档: p.archived,
      下一步: short(p.next ?? '', 180),
      待办来源: p.nextSource,
      仓库: p.repo,
      所属产品: r.groups.filter((g) => g.members.includes(p)).map((g) => g.name),
      开发版本: p.version,
      目标用户: p.audience,
      资料日期: p.updated,
      风险: p.risk.slice(0, 3).map((x) => [short(x.title, 160), x.source]),
      统计: {
        待办中已实现待验收: p.tasks.length ? p.awaitingAcceptance : null,
        已验证: p.tasks.length ? p.done.length : null,
        待办: p.tasks.length ? p.todo.length : null,
        风险: p.tasks.length ? p.risk.length : null,
      },
      最近提交: c && [
        c.sha,
        c.date,
        short(c.title, 120),
        p.history ? '汇总仓库' : 'projects/' + p.id + '/status.json',
      ],
      发布: p.channels.map((x) => [x.scope, x.status, x.version, x.date]),
      待核实渠道: p.pendingChannels,
      历史日记: p.content.latest?.path,
    })
  }
  // A project can participate in just one feature of a multi-project product.
  if (project) {
    for (const g of r.groups) {
      for (const f of g.status.features) {
        if (!f.projects.includes(project.id)) continue
        add({
          来源: 'products/' + g.id + '/status.json',
          产品功能: g.id + '/' + f.id,
          标题: short(f.title, 160),
          功能状态: f.status,
          上线: f.rollout ?? null,
        })
      }
    }
  }
  const changes = data.changes
    .filter((c) => key === 'all' || members.some((p) => c.projects.includes(p.id)))
    .sort(
      (a, b) =>
        Number('change:' + b.id === route) - Number('change:' + a.id === route) ||
        Number(openChange(b)) - Number(openChange(a)),
    )
  for (const c of changes)
    add({
      来源: changePath(c.id),
      状态: c.status,
      牵头: c.owner,
      涉及: c.projects,
      目标: short(c.goal, 200),
      结论: short(c.result, 480),
      验收: short(c.acceptance, 150),
    })
  for (const p of [...groups, ...members]) {
    const s = p.status
    if (!s) continue
    const source =
      ('source' in p ? p.source : undefined) ??
      ('work' in s ? 'projects/' : 'products/') + s.id + '/status.json'
    for (const item of [
      ...('work' in s
        ? [...s.work, ...s.dependencies, ...s.decisions]
        : [...s.features, ...s.needs]),
      ...s.tests,
    ])
      add({ 来源: source, 条目: item })
    for (const q of s.questions) add({ 来源: source, 资料待确认: q })
  }
  if (project || group) {
    for (const member of members) {
      const readme = member.source ?? 'projects/' + member.id + '/README.md'
      if (readme !== selected && !pins.has(readme)) excerpt(readme, 1200)
      const latest = member.content.files
        .filter((f) => f.startsWith('reports/' + member.id + '/') && f.endsWith('.md'))
        .sort()
        .at(-1)
      if (latest && latest !== selected && !pins.has(latest)) excerpt(latest, 1100)
    }
    if (group && group.readme !== selected && !pins.has(group.readme)) excerpt(group.readme, 1500)
  }
  const files = new Set([
    project?.content.latest?.path,
    ...groups.flatMap((g) => [g.logs[0]?.path, g.research]),
    ...members.map((p) => p.content.latest?.path),
  ])
  for (const f of files)
    if (f && f !== selected && !pins.has(f)) excerpt(f, key === 'all' ? 1150 : 2600)
  return {
    label,
    materials: JSON.stringify({
      资料范围: label,
      仓库: data.repository ?? '本机目录（含未提交内容）',
      版本: data.revision,
      同步时间: data.readAt,
      离线: !!data.offline,
      省略条数: omitted,
      记录: records,
    }),
  }
}
