import { useEffect, useRef } from 'react'
import { parseLinkAuthRequired } from '@shared/linked-directory-access'
import { useFsStore } from '../../stores/fs-store'

/** 编辑器加载失败视图：链接目录授权失效时给出可读说明和授权入口，其余错误原样显示。 */
export function EditorLoadErrorBody({
  title,
  error,
  retryLabel,
  onRetry,
}: {
  title: string
  error: string
  retryLabel: string
  onRetry?: () => void
}): React.ReactElement {
  const linkPath = parseLinkAuthRequired(error)
  const linkGrantVersion = useFsStore((state) => state.linkGrantVersion)
  const seenGrantVersion = useRef(linkGrantVersion)
  const onRetryRef = useRef(onRetry)
  onRetryRef.current = onRetry

  // 用户在文件树或其他标签页完成授权后，自动重试一次读取
  useEffect(() => {
    if (linkGrantVersion === seenGrantVersion.current) return
    seenGrantVersion.current = linkGrantVersion
    if (linkPath) onRetryRef.current?.()
  }, [linkGrantVersion, linkPath])

  if (!linkPath) {
    return (
      <div className="markdown-parse-blocked">
        <strong>{title}</strong>
        <span>{error}</span>
        {onRetry && (
          <button type="button" onClick={onRetry}>
            {retryLabel}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="markdown-parse-blocked">
      <strong>{title}</strong>
      <span>
        文件位于链接目录 {linkPath}{' '}
        中，该链接指向项目外的目录，访问授权已失效或尚未授予。允许访问后即可继续打开。
      </span>
      <button
        type="button"
        onClick={() => void useFsStore.getState().authorizeLinkedDirectory(linkPath)}
      >
        允许访问链接目录
      </button>
    </div>
  )
}
