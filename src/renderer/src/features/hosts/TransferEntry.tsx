import { useEffect } from 'react'
import { useTransfersView, transfer, busy, pending, percent } from './transfer-view'
import { selectTransfer, TRANSFER_SCOPE_ID, TRANSFER_TITLE, openHostsWorkbench } from './navigation'
import { useHostsStore } from './hosts-store'

export function TransferEntry() {
  const jobs = useTransfersView((s) => s.jobs)
  const selected = useHostsStore((s) => s.selectedId === TRANSFER_SCOPE_ID)
  const active = jobs.filter(busy).length
  return (
    <button className={'hosts-btn' + (selected ? ' primary' : '')} onClick={selectTransfer}>
      {TRANSFER_TITLE}
      {active > 0 && ' · ' + active + ' 项进行中'}
    </button>
  )
}

export function TransferStatus() {
  const jobs = useTransfersView((s) => s.jobs)
  const active = jobs.filter(busy)
  const waiting = jobs.filter(pending)
  const polling = active.length > 0
  useEffect(() => {
    let live = true
    let inFlight = false
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      if (
        inFlight ||
        document.visibilityState !== 'visible' ||
        !window.cclinkStudio?.hosts?.transfer
      )
        return
      inFlight = true
      await transfer({ action: 'status' })
      inFlight = false
      if (live && polling && document.visibilityState === 'visible')
        timer = setTimeout(() => void update(), 400)
    }
    function visibility() {
      clearTimeout(timer)
      if (document.visibilityState === 'visible') void update()
    }
    document.addEventListener('visibilitychange', visibility)
    void update()
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      live = false
      clearTimeout(timer)
    }
  }, [polling])
  if (!waiting.length) return null
  const job = active.find((j) => j.state !== 'queued') ?? active[0]
  return (
    <button
      className="status-bar-item"
      style={{ flexShrink: 0 }}
      onClick={async () => {
        if (await openHostsWorkbench()) selectTransfer()
      }}
    >
      文件互传 ·{' '}
      {job
        ? active.length + ' 项 ' + percent(job) + '%'
        : waiting.some((j) => j.conflict)
          ? '等待处理同名'
          : waiting.every((j) => j.state === 'interrupted')
            ? waiting.length + ' 项已中断'
            : waiting.length + ' 项待处理'}
    </button>
  )
}
