import { useEffect, useState } from 'react'
import type { SshConfigScan } from '@shared/hosts'
import { useToastStore } from '../../components/common/Toast'
import { HostDialog } from './HostDialog'
import { hostErrorText, loadHosts, openHostDialog } from './hosts-store'
import { selectHost } from './navigation'

export function ImportSshConfigDialog(): React.ReactElement {
  const [scan, setScan] = useState<SshConfigScan | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    window.cclinkStudio.hosts
      .scanSshConfig()
      .then((result) => {
        if (!alive) return
        setScan(result)
        setChosen(result.candidates.filter((item) => !item.imported).map((item) => item.alias))
      })
      .catch((reason) => {
        if (alive) setError(hostErrorText(reason))
      })
    return () => {
      alive = false
    }
  }, [])

  async function confirm(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const added = await window.cclinkStudio.hosts.importSshConfig(chosen)
      await loadHosts()
      openHostDialog(null)
      if (added[0]) selectHost(added[0].id, added[0].name)
      const shared = added.filter((host) => host.allowAi).length
      useToastStore
        .getState()
        .show(
          `已导入 ${added.length} 台主机` +
            (shared ? `，其中 ${shared} 台局域网主机默认交给 AI，可在概览页关闭` : ''),
          'success',
          { durationMs: 8000 },
        )
    } catch (reason) {
      setError(hostErrorText(reason))
      setBusy(false)
    }
  }

  const selectable =
    scan?.candidates.filter((item) => !item.imported).map((item) => item.alias) ?? []
  const allSelected = selectable.length > 0 && chosen.length === selectable.length

  return (
    <HostDialog
      title="从 ~/.ssh/config 导入"
      busy={busy}
      footer={
        <>
          <span className="hosts-muted">
            已选 {chosen.length} 台新主机
            {selectable.length > 1 && (
              <>
                {' · '}
                <button
                  type="button"
                  className="hosts-link"
                  disabled={busy}
                  onClick={() => setChosen(allSelected ? [] : selectable)}
                >
                  {allSelected ? '清空选择' : '全选'}
                </button>
              </>
            )}
          </span>
          <span className="hosts-dialog-buttons">
            <button type="button" disabled={busy} onClick={() => openHostDialog(null)}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !chosen.length}
              onClick={() => void confirm()}
            >
              导入所选主机
            </button>
          </span>
        </>
      }
    >
      <p className="hosts-notice">
        只读解析本机 <code>~/.ssh/config</code>，按 Host 别名引用。Studio 不改写
        config，也不读取或复制你的私钥。局域网主机导入后默认交给 AI，可随时关闭。
      </p>
      {!scan && !error && <p role="status">正在读取…</p>}
      {scan?.state === 'missing' && <p>这台电脑没有 ~/.ssh/config，可以手动添加 SSH 主机。</p>}
      {scan?.state === 'unreadable' && (
        <p className="hosts-error">无法读取 ~/.ssh/config，请检查文件权限。</p>
      )}
      {scan?.state === 'ready' && !scan.candidates.length && (
        <p>没有可导入的主机。通配规则（如 Host *）会自动跳过。</p>
      )}
      <div className="hosts-import">
        {scan?.candidates.map((item) => (
          <label key={item.alias} className={item.imported ? 'imported' : undefined}>
            <input
              type="checkbox"
              disabled={item.imported || busy}
              checked={item.imported || chosen.includes(item.alias)}
              onChange={(event) =>
                setChosen((current) =>
                  event.target.checked
                    ? [...current, item.alias]
                    : current.filter((alias) => alias !== item.alias),
                )
              }
            />
            <span>
              <strong>{item.alias}</strong>
              <code>
                {item.user ? item.user + '@' : ''}
                {item.address}:{item.port}
              </code>
            </span>
            {item.imported && <span className="hosts-tag">已导入</span>}
            {item.lan && <span className="hosts-tag lan">局域网</span>}
          </label>
        ))}
      </div>
      {!!scan?.warnings.length && (
        <ul className="hosts-notice warn">
          {scan.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {error && (
        <p className="hosts-error" role="alert">
          {error}
        </p>
      )}
    </HostDialog>
  )
}
