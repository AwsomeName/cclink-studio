import { changePath, short, type Research } from './research-model'
import { openChange } from './board-model'

// Only include bounded, relevant excerpts. Do not forward the workspace, CLI
// identity, local directory, arbitrary attachments or the whole snapshot.
export function researchReading(r: Research, path: string[], scope: string, file: string) {
  const { data } = r
  const route = path.at(-1) ?? 'home'
  const parent = path.at(-2)
  const follow = /^(product|project):/.test(route)
    ? route
    : (route.startsWith('file:') || route.startsWith('change:')) &&
        parent &&
        /^(product|project):/.test(parent) &&
        route !== 'file:projects/registry.json'
      ? parent
      : undefined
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
    if (text) add({ 文件: path, 摘录: short(text, max) })
  }
  if (selected) excerpt(selected, 3600)
  for (const g of groups)
    add({
      产品: g.name,
      来源: 'products/' + g.id + '/status.json',
      成员: g.projects,
      摘要: short(g.summary, 200),
      日期: g.updated,
      阶段: g.stage,
      进展: short(g.progress, 300),
      下一步: short(g.next ?? '', 220),
      日记: g.logs[0]?.path,
      资料: g.research,
    })
  for (const p of members) {
    const c = p.commits[0]
    add({
      项目: p.id,
      名称: p.name,
      来源: p.status ? 'projects/' + p.id + '/status.json' : 'projects/registry.json',
      职责: short(p.scope, 180),
      摘要: short(p.summary, 240),
      阶段: p.stage,
      核对日期: p.status?.updated,
      下一步: short(p.next ?? '', 180),
      待办来源: p.nextSource,
      仓库: p.repo,
      所属产品: r.groups.filter((g) => g.members.includes(p)).map((g) => g.name),
      版本: p.version,
      资料日期: p.updated,
      风险: p.risk.slice(0, 3).map((x) => [short(x.title, 160), x.source]),
      统计: {
        已完成: p.done.length || null,
        待办: p.todo.length || null,
        风险: p.risk.length || null,
      },
      最近提交: c && [
        c.sha,
        c.date,
        short(c.title, 120),
        p.status?.commit ? 'projects/' + p.id + '/status.json' : '汇总仓库',
      ],
      发布: p.release,
      日记: p.content.latest?.path,
    })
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
    const source = ('work' in s ? 'projects/' : 'products/') + s.id + '/status.json'
    for (const item of [
      ...('work' in s
        ? [...s.work, ...s.dependencies, ...s.decisions]
        : [...s.features, ...s.needs]),
      ...s.tests,
      ...s.questions,
    ])
      add({ 来源: source, 条目: item })
  }
  if (project || group) {
    for (const member of members) {
      const readme = 'projects/' + member.id + '/README.md'
      if (readme !== selected) excerpt(readme, 1200)
      const latest = member.content.files
        .filter((f) => f.startsWith('reports/' + member.id + '/') && f.endsWith('.md'))
        .sort()
        .at(-1)
      if (latest && latest !== selected) excerpt(latest, 1100)
    }
    if (group && group.readme !== selected) excerpt(group.readme, 1500)
  }
  const files = new Set([
    project?.content.latest?.path,
    ...groups.flatMap((g) => [g.logs[0]?.path, g.research]),
    ...members.map((p) => p.content.latest?.path),
  ])
  for (const f of files) if (f && f !== selected) excerpt(f, key === 'all' ? 1150 : 2600)
  return {
    label,
    materials: JSON.stringify({
      资料范围: label,
      仓库: data.repository ?? '本机目录（含未提交内容）',
      版本: data.revision,
      离线: !!data.offline,
      省略条数: omitted,
      记录: records,
    }),
  }
}
