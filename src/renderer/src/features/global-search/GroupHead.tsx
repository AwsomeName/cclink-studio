import type { ReactNode } from 'react'
import { useWebSearchStatus } from '../../components/settings/use-web-search-usage'
import { planSearch } from '@shared/web-search/search-plan'
import { SEARCH_NAMES, type SearchProviderId } from '@shared/web-search/web-search-types'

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
  const { status, failed } = useWebSearchStatus()
  const providers =
    status && !failed
      ? status.policy.order.flatMap((id) =>
          status.providers.filter((item) => item.id === id && item.enabled && item.verifiedAt),
        )
      : undefined
  const route =
    status && !failed
      ? planSearch(status.policy, status.providers, {}, { serial: true })
      : undefined
  const detail =
    status?.state === 'ready' && route
      ? route.providers.map((id) => SEARCH_NAMES[id]).join(' → ') || route.skipped.join('，')
      : status?.reason
  return (
    <>
      <button type="button" aria-pressed={!value} onClick={() => choose()}>
        自动选择{detail && !failed ? ' · ' + detail : ''}
      </button>
      {providers?.map(({ id, cooldown }) => (
        <button type="button" key={id} aria-pressed={value === id} onClick={() => choose(id)}>
          {SEARCH_NAMES[id]}
          {cooldown && cooldown.until > Date.now() && `（${cooldown.status} 冷却中）`}
        </button>
      ))}
      {!providers && <span>{failed ? '无法读取搜索服务' : '正在读取服务…'}</span>}
      <button type="button" onClick={settings}>
        搜索服务设置
      </button>
    </>
  )
}
