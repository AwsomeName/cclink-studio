import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { KAGGLE_HOST, KAGGLE_TITLE } from '@shared/kaggle-compute'
import { useToastStore } from '../../components/common/Toast'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { elapsed, useTime } from './ComputeJobs'
import {
  external,
  hours,
  kaggle,
  projectName,
  running,
  useKaggleView,
  watchKaggle,
} from './kaggle-view'
import { openHostOverview } from './navigation'
export function KaggleBadge() {
  const state = useKaggleView((s) => s.snapshot)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null)
  const job = state?.jobs.find(running)
  const visible = !!job || external(state)
  const now = useTime(!!job)
  useEffect(watchKaggle, [])
  useFloatingSurfaceRegistration(open && visible)
  useEscapeDismiss(open, () => setOpen(false))
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (!button.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node))
        setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  if (!visible || !state) return null
  function jump(p: Promise<unknown>) {
    setOpen(false)
    void p.catch((e) => useToastStore.getState().show(String(e), 'error'))
  }
  return (
    <>
      <button
        ref={button}
        className="colab-badge"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Kaggle{' '}
        {job
          ? (job.gpu === 'CPU' ? 'CPU' : 'T4 x2') + ' ' + elapsed(now, job.startedAt)
          : '外部占用待核实'}{' '}
        · {hours(state.quota?.gpu?.remainingSec)} 剩余
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            className="hosts-card colab-pop"
            role="dialog"
            aria-label="Kaggle 配额"
            style={{
              left: Math.max(
                8,
                Math.min(
                  window.innerWidth - 420,
                  button.current?.getBoundingClientRect().left ?? 8,
                ),
              ),
            }}
          >
            {state.jobs.filter(running).map((j) => (
              <div key={j.id} className="colab-row">
                {j.script} · {projectName(j.workspaceId)} · {j.gpu} · {j.minutes} 分钟
                <button
                  className="hosts-btn"
                  onClick={() => jump(kaggle({ action: 'open-url', page: 'job', id: j.id }))}
                >
                  在 Kaggle 页面取消 ↗
                </button>
              </div>
            ))}
            {external(state) && (
              <div className="colab-row">
                GPU 预留 {hours(state.quota?.gpu?.reservedSec)} · TPU 预留{' '}
                {hours(state.quota?.tpu?.reservedSec)}
                <button
                  className="hosts-btn"
                  onClick={() => jump(kaggle({ action: 'open-url', page: 'events' }))}
                >
                  核查外部会话
                </button>
              </div>
            )}
            <button
              className="hosts-btn"
              onClick={() => jump(openHostOverview(KAGGLE_HOST, KAGGLE_TITLE))}
            >
              主机 → Kaggle GPU
            </button>
          </div>,
          document.body,
        )}
    </>
  )
}
