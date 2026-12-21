import { useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { useFsStore } from '../../stores/fs-store'
import { openLocalFile } from './open-local-path'
import './local-file-bar.css'

export function LocalFileBar({
  path,
  matched,
  remote,
  editable,
}: {
  path: string
  matched?: string
  remote: boolean
  editable: boolean
}) {
  const [collapsed, setCollapsed] = useState(false)
  const folder = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))) || '/'
  return (
    <div className="local-file-bar">
      <button
        type="button"
        aria-label="本机文件信息"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
      >
        {collapsed ? '▸' : '▾'}
      </button>
      <span title={path}>
        {remote ? '本机文件 · 仅此电脑可见，未上传到远程主机 · ' : ''}
        {/\.(work|longterm)\.md$/i.test(path) ? '当前项目外，以普通 Markdown 打开 · ' : ''}
        {path}
        {!collapsed && editable && ' · 项目外首次保存需确认'}
      </span>
      {!collapsed && (
        <>
          {matched ? (
            <button
              type="button"
              onClick={() => void openLocalFile(path, { switchToMatchedWorkspace: true })}
            >
              切换到「{matched.split(/[\\/]/).at(-1)}」
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                void useFsStore
                  .getState()
                  .openWorkspacePicker({ title: '将所在文件夹作为项目打开', defaultPath: folder })
              }
            >
              将所在文件夹作为项目打开
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              void window.cclinkStudio.fs
                .revealLocalPath(path)
                .catch((error: unknown) =>
                  useToastStore
                    .getState()
                    .show(error instanceof Error ? error.message : String(error), 'error'),
                )
            }
          >
            在 Finder 中显示
          </button>
        </>
      )}
    </div>
  )
}
