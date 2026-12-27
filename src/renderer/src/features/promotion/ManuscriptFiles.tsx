import { useEffect, useState } from 'react'
import type {
  Manuscript,
  ManuscriptPlatform,
  SubmissionRef,
} from '@shared/article-publishing/submission'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { getArticlePublishingFileDetails } from '../article-publishing/article-publishing-tab'
import { openOriginal, openRecords, readManuscript } from './submission-navigation'
import './submissions.css'

const kinds = { markdown: '正文', image: '图片', gif: 'GIF', video: '视频', file: '文件' }

export function ManuscriptFiles({ manuscript }: { manuscript: Manuscript }) {
  return (
    <div className="submission-files">
      <strong title={manuscript.ref.path}>
        {manuscript.ref.path.split(/[\\/]/u).at(-1)} · {manuscript.files.length} 个文件
      </strong>
      <ul>
        {manuscript.files.map((file) => (
          <li key={file.path}>
            <small>{kinds[file.kind]}</small>
            <span title={file.path}>{file.name}</span>
            <small>{(file.size / 1024).toFixed(1)} KB</small>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ManuscriptCard({
  workspaceRef,
  markdownPath,
  platform,
  submission,
  onRefresh,
  numbered,
}: {
  workspaceRef: LocalWorkspaceRef
  markdownPath: string
  platform: ManuscriptPlatform
  submission?: SubmissionRef
  onRefresh?: () => void
  numbered?: boolean
}) {
  const [manuscript, setManuscript] = useState<Manuscript>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const path = submission?.path ?? markdownPath
  useEffect(() => {
    let live = true
    setManuscript(undefined)
    setError('')
    void readManuscript(workspaceRef, path, platform)
      .then((result) => {
        if (!live) return
        if (
          result.ref.markdownPath !== markdownPath ||
          (submission && submission.key !== result.ref.key)
        )
          throw Error('原稿路径或项目已变化，请重新核对。')
        setManuscript(result)
      })
      .catch((reason) => {
        if (live) setError(String(reason))
      })
    return () => {
      live = false
    }
  }, [path, workspaceRef, platform, markdownPath, submission, revision])
  return (
    <section className="article-publishing-card submission-manuscript">
      <header>
        <h2>
          {numbered && '1. '}本次投递稿件{path !== markdownPath && '文件夹'}
        </h2>
        <div className="article-publishing-actions">
          <button
            type="button"
            onClick={() => {
              refresh((n) => n + 1)
              onRefresh?.()
            }}
          >
            刷新清单
          </button>
          <button
            type="button"
            onClick={() => void openOriginal(workspaceRef, markdownPath, platform)}
          >
            打开原稿
          </button>
          <button type="button" onClick={() => openRecords(workspaceRef)}>
            全部投稿记录
          </button>
        </div>
      </header>
      <p className="submission-path" title={path}>
        {getArticlePublishingFileDetails(path, workspaceRef.path).workspaceRelativePath ?? path}
      </p>
      {error ? (
        <div className="article-publishing-error" role="alert">
          {error}
        </div>
      ) : manuscript ? (
        <ManuscriptFiles manuscript={manuscript} />
      ) : (
        <p>正在核对文件…</p>
      )}
      <small>
        {platform === 'wechat'
          ? '请手动上传所需配图。'
          : platform === 'xiaohongshu'
            ? '仅传送下方确认的定稿与配图。'
            : '网页投稿只使用正文中引用且平台支持的图片。'}
        视频仅列出，不会自动上传。
      </small>
    </section>
  )
}
