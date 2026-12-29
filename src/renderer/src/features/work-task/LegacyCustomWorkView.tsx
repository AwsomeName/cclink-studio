import React from 'react'
import { reviewReport } from '@shared/work-task/custom-review'
import { WORK_TASK_STATUS_LABEL, type WorkTaskProperties } from '@shared/work-task/work-task-file'

export function LegacyCustomWorkView({
  properties,
  path,
  openAsText,
}: {
  properties: WorkTaskProperties
  path: string
  openAsText: () => void
}) {
  const [busy, setBusy] = React.useState(false)
  const [notice, setNotice] = React.useState('')
  const { title, status, custom } = properties
  if (!custom) return <button onClick={openAsText}>以 Markdown 打开</button>
  const report = reviewReport(title, custom)
  async function save() {
    setBusy(true)
    setNotice('')
    try {
      const { dialog, fs } = window.cclinkStudio
      const target = await dialog.showSaveDialog({
        title: '导出 Markdown',
        defaultPath: path.replace(/\.work\.md$/i, '-报告.md'),
        editorSaveAs: true,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      })
      if (target.canceled) return
      if (
        !target.filePath ||
        target.markdownTargetHash !== null ||
        !target.saveAsId ||
        /\.work\.md$/i.test(target.filePath)
      )
        throw Error('请选择新的 Markdown 文件，不能覆盖已有文件')
      const saved = await fs.saveTextDocument({
        filePath: target.filePath,
        content: report + '\n',
        expectedHash: null,
        saveAsId: target.saveAsId,
      })
      if (saved.status !== 'saved') throw Error('目标文件已变化，请重新导出')
      setNotice('已导出 Markdown')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="work-task-view">
      <div className="work-task-broken">
        <strong role="note">旧版自定义工作，仅供查看</strong>
        <h2>
          {title} · {WORK_TASK_STATUS_LABEL[status]}
        </h2>
        <div className="work-task-form-actions">
          <button onClick={openAsText}>以 Markdown 打开</button>
          <button disabled={busy} onClick={() => void save()}>
            导出 Markdown
          </button>
        </div>
        {notice && <p role="status">{notice}</p>}
        <pre className="work-task-raw">{report}</pre>
      </div>
    </section>
  )
}
