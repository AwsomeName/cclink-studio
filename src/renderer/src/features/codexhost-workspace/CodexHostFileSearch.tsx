import { useState } from 'react'
import { IconSearch } from '../../components/common/Icons'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CodexHostSearch } from '@shared/codexhost-workspace'

export function CodexHostFileSearch({
  workspaceRef,
  onOpen,
}: {
  workspaceRef: RemoteWorkspaceRef
  onOpen: (path: string, line?: number) => void
}) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<CodexHostSearch | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function search() {
    setBusy(true)
    setResult(null)
    setError('')
    try {
      const response = await window.cclinkStudio.codexHostWorkspace.search({
        ref: workspaceRef,
        query: query.trim(),
      })
      if (response.success) setResult(response.value)
      else setError(response.error.message)
    } catch {
      setError('项目搜索失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <form
        className="remote-tree-search"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && query.trim()) void search()
        }}
      >
        <input
          aria-label="搜索文件名或内容"
          placeholder="搜索文件名或内容"
          maxLength={512}
          value={query}
          disabled={busy}
          onChange={(e) => {
            setQuery(e.target.value)
            setResult(null)
          }}
        />
        <button
          className="file-tree-toolbar-btn"
          type="submit"
          title="搜索"
          aria-label="搜索"
          disabled={busy || !query.trim()}
        >
          <IconSearch size={13} />
        </button>
      </form>
      {busy && (
        <div className="cclink-inline-notice" role="status">
          搜索中…
        </div>
      )}
      {error && (
        <div className="cclink-inline-notice error" role="alert">
          {error}
        </div>
      )}
      {result && (
        <div className="remote-tree-results">
          {!result.hits.length && '未找到匹配项'}
          {result.hits.map((hit) => (
            <button key={JSON.stringify(hit)} onClick={() => onOpen(hit.path, hit.line)}>
              {hit.path.slice(workspaceRef.path.replace(/\/$/u, '').length + 1)}
              {hit.line && ' · 第 ' + hit.line + ' 行'}
            </button>
          ))}
          {result.partial && <small>仅显示已扫描范围内的结果</small>}
        </div>
      )}
    </>
  )
}
