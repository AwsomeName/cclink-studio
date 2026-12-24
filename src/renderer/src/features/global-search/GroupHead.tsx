import { useEffect, useState, type ReactNode } from 'react'
import {
  SEARCH_NAMES,
  type SearchProviderId,
  type SearchProviderStatus,
} from '@shared/web-search/web-search-types'

export interface GroupStatus {
  text: string
  error?: boolean
  action?: { label: string; run: () => void }
  settings?: () => void
}

export function GroupHead({
  id,
  label,
  detail,
  count,
  open,
  setOpen,
  menu,
}: {
  id: string
  label: string
  detail?: string
  count: number
  open: boolean
  setOpen: (open: boolean) => void
  menu?: ReactNode
}) {
  return (
    <div className="gs-group-head">
      <span id={id}>{label}</span>
      {detail && <code>{detail}</code>}
      {count > 0 && <span>· {count}</span>}
      {menu && (
        <div className="gs-more" data-gs-menu>
          <button
            type="button"
            aria-label={label + '选项'}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            ···
          </button>
          {open && <div className="gs-popover">{menu}</div>}
        </div>
      )}
    </div>
  )
}

export function GroupStatusLine({ status, done }: { status: GroupStatus; done: () => void }) {
  const { action } = status
  return (
    <div className="gs-status" role="status" data-error={status.error}>
      <span>{status.text}</span>
      {status.settings && (
        <button type="button" className="gs-link" onClick={status.settings}>
          去设置
        </button>
      )}
      {action && (
        <button
          type="button"
          className="gs-link"
          onClick={() => {
            action.run()
            done()
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}

/** 只列出已经验证并启用的服务。读取状态不会发送搜索词。 */
export function ProviderMenu({
  value,
  choose,
  settings,
}: {
  value?: SearchProviderId
  choose: (provider?: SearchProviderId) => void
  settings: () => void
}) {
  const [providers, setProviders] = useState<SearchProviderStatus[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    window.cclinkStudio.webSearch.getStatus().then(
      (result) => {
        if (!active) return
        if (result.success)
          setProviders(result.data.providers.filter((item) => item.enabled && item.verifiedAt))
        else setError(result.error)
      },
      () => {
        if (active) setError('无法读取搜索服务')
      },
    )
    return () => {
      active = false
    }
  }, [])
  return (
    <>
      <button type="button" aria-pressed={!value} onClick={() => choose()}>
        自动选择
      </button>
      {providers?.map(({ id }) => (
        <button type="button" key={id} aria-pressed={value === id} onClick={() => choose(id)}>
          {SEARCH_NAMES[id]}
        </button>
      ))}
      {!providers && <span>{error || '正在读取服务…'}</span>}
      <button type="button" onClick={settings}>
        搜索服务设置
      </button>
    </>
  )
}
