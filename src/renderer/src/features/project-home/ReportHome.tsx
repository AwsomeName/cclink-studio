import { useEffect, useState } from 'react'
import { checkPreviousHome, type ProjectHome } from '@shared/project-home-v2'

function comparison(a: string, b: string) {
  const before = a.split('\n'),
    after = b.split('\n')
  let i = 0,
    j = 0
  const len = Math.min(before.length, after.length)
  while (i < len && before[i] === after[i]) i++
  while (j < len - i && before.at(-1 - j) === after.at(-1 - j)) j++
  return [
    ...before.slice(i, before.length - j).map((l) => '- ' + l),
    ...after.slice(i, after.length - j).map((l) => '+ ' + l),
  ].join('\n')
}
export function ReportHome({ doc, raw }: { doc: ProjectHome; raw: string }) {
  const { project, repo } = doc.meta
  const path = 'projects/' + project + '/STUDIO_HOME.md'
  const [state, set] = useState<{ summary: string; diff?: string; allow?: boolean }>({
    summary: '正在核对已有快照…',
  })
  const [message, notify] = useState('')
  useEffect(() => {
    let active = true
    async function inspect() {
      const data = await window.cclinkStudio.workspaceState.hubOverview('refresh')
      const entry = data?.projects.find((p) => p.id === project)
      if (!data || !entry?.repo || entry.archived || (repo && repo !== entry.repo))
        throw Error('请核对已连接来源中的项目登记和仓库。')
      const prev = data.documents[path]
      if (data.files.includes(path) && !prev) throw Error('快照未载入原文，请先在项目管理同步。')
      const receipt = data.homeReceipts?.[project]
      if (data.files.includes(path.replace('.md', '.receipt.json')) && !receipt)
        throw Error('快照回执不一致，请先检查汇报版本。')
      if (prev) checkPreviousHome(prev, doc, entry.repo)
      const label =
        (data.repository ?? '本机目录') +
        ' · ' +
        new Date(data.readAt).toLocaleString() +
        (data.offline ? ' · 离线快照' : '')
      if (active)
        set({
          summary: label + ' · ' + (prev === raw ? '原文一致' : prev ? '与本地有差异' : '首次汇报'),
          diff: comparison(prev ?? '', raw),
          allow: prev !== raw || !receipt,
        })
    }
    void inspect().catch((e: unknown) => {
      if (active) set({ summary: e instanceof Error ? e.message : '请先连接项目管理数据来源。' })
    })
    return () => {
      active = false
    }
  }, [project, repo, raw, path, doc])
  return (
    <>
      <h3>汇报目标</h3>
      <code>{path}</code>
      <p>
        {doc.title} · {doc.meta.updated} · {doc.work.length} 个工作项
      </p>
      <h3>本机快照对照</h3>
      <p>{state.summary}</p>
      {state.diff && (
        <details>
          <summary>查看变更</summary>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{state.diff}</pre>
        </details>
      )}
      <h3>由项目方提交</h3>
      <p>
        请在有两个仓库权限的项目会话中执行。提交前核对最新差异，提交后在项目管理中同步。这里不会写入
        Hub。
      </p>
      <button
        className="ph-btn"
        disabled={!state.allow || !!doc.warnings.length}
        onClick={() =>
          void navigator.clipboard
            .writeText(
              '请核对当前项目 ' +
                project +
                ' 的根文件 STUDIO_HOME.md，按项目首页 v2 约定将原文和核对回执同步到已配置的 Hub 的 projects/' +
                project +
                '/，检查项目身份、依据与并发更新，推送后回读比对。只更新本项目，不发版。',
            )
            .then(
              () => notify('已复制汇报指令，尚未提交'),
              () => notify('复制失败'),
            )
        }
      >
        复制汇报指令
      </button>
      <p role="status">{doc.warnings.length ? '请先补齐工作与测试依据。' : message}</p>
    </>
  )
}
