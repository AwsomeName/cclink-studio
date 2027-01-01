import { pickUpload } from './upload-command'
import { DriveFootprint } from './DriveFootprint'
import { useState } from 'react'
import { cloudSize, driveFolder } from '@shared/cloud-storage'
import { useDriveStatus } from './cloud-storage-store'
import { openDrive } from './navigation'
import './cloud-storage.css'
export function DriveSummary({ root }: { root: string }) {
  const status = useDriveStatus()
  const [summary, show] = useState<{ revision: number; binding?: string; text: string }>()
  async function inspect() {
    const page = await window.cclinkStudio.cloudStorage
      .query({ action: 'list', scope: 'workspace' })
      .catch(() => undefined)
    if (!page || !status) return
    if (!page.ok) {
      show({ ...status, text: page.safeMessage })
      return
    }
    const files = page.files?.filter((f) => f.mimeType !== driveFolder) ?? []
    const total = files.every((f) => f.size !== undefined)
      ? cloudSize(String(files.reduce((n, f) => n + BigInt(f.size!), 0n)))
      : '大小未知'
    show({
      revision: page.status.revision,
      binding: page.status.binding,
      text:
        '项目目录 · ' +
        files.length +
        ' 个文件 · ' +
        total +
        (page.cursor || page.incomplete ? ' · 部分结果' : ' · 不含子目录'),
    })
  }
  return (
    <div className="drive-home drive-row">
      <button onClick={() => openDrive(root)}>☁　打开云盘</button>
      <button onClick={() => pickUpload(root)}>↑ 上传成片到云盘</button>
      <DriveFootprint root={root} />
      <span>
        {status?.connected
          ? status.alias + ' · ' + cloudSize(status.usage) + ' / ' + cloudSize(status.limit)
          : status?.authorized
            ? 'Google Drive · 待核验'
            : 'Google Drive · 未连接'}
      </span>
      {status?.authorized && <button onClick={() => void inspect()}>核对项目清单</button>}
      {summary && summary.revision === status?.revision && summary.binding === status.binding && (
        <span>{summary.text}</span>
      )}
    </div>
  )
}
