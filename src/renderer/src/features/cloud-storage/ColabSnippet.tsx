import { useState } from 'react'
import { formatColab } from '@shared/cloud-storage'

export function ColabSnippet({ path }: { path: string }) {
  const [message, report] = useState('')
  const snippet = formatColab(path)
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      report('已复制')
    } catch {
      report('复制失败，请手动选择并复制')
    }
  }
  return (
    <details className="drive-colab">
      <summary>
        Colab 挂载路径　<code>{path}</code>
      </summary>
      <pre>{snippet}</pre>
      <div className="drive-row">
        <button onClick={() => void copy(path)}>复制路径</button>
        <button onClick={() => void copy(snippet)}>复制 Colab 挂载代码</button>
        <span role="status">{message}</span>
      </div>
    </details>
  )
}
