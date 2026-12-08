import { useState } from 'react'
import { pendingSkips } from '@shared/owner/research'
import { next, type Affair } from './affair'
import {
  confirmAmendment,
  confirmResearch,
  continueSameSources,
  converse,
  declineSkip,
  deliverPartial,
  grantSkip,
  proposeSources,
  research,
  unfinishedWorker,
} from './research-work'
import { blockedOnYou } from './owner-signals'
import { openOwnerAffair } from './owner-workbench'
import { useOwnerView } from './owner-view-store'

// What an affair needs from you, with the buttons that answer it in place (docs/design/
// owner-im-2026-12-04 §3, §5). The board's cards and the employee's main chat show the same
// asks; the full explanation and every option stay in the affair itself, one click away.

export type QuickAction = {
  label: string
  primary?: boolean
  hint?: string
  run: () => unknown
}
/** red: the affair cannot go on without you. gray: something to look at when free. */
export type AffairAsk = {
  tone: 'red' | 'gray'
  title: string
  detail: string
  actions: QuickAction[]
}

/** Opens the affair: its detail in the middle. */
export const openAffair = (a: Pick<Affair, 'id'>) => () => openOwnerAffair(a.id)
/** Opens the affair and, inside it, its deliverable. */
export function openReport(a: Affair): void {
  openOwnerAffair(a.id)
  const name = a.directory?.reportFile
  if (name) useOwnerView.getState().open(a.id, { kind: 'affair', name })
}

const fileName = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

export function affairAsk(a: Affair, running: boolean): AffairAsk | null {
  const [state, detail] = next(a, running)
  const look = { label: '去看看', run: openAffair(a) }
  if (a.paused)
    return blockedOnYou(a, running)
      ? { tone: 'red', title: state, detail: a.paused.reason, actions: [look] }
      : null
  if (a.directory?.error)
    return { tone: 'red', title: '文件待保存', detail, actions: [{ ...look, label: '去处理' }] }
  const r = a.research
  if (!r) {
    if (['等我确认', '等我提供资料', '需要处理', '待保存'].includes(state))
      return { tone: 'red', title: state, detail, actions: [{ ...look, label: '去处理' }] }
    return null
  }
  if (running) return null
  if (state === '待恢复' || r.phase === 'error')
    return {
      tone: 'red',
      title: state === '待恢复' ? '上次中断了' : '上一步没完成',
      detail: (state === '待恢复' ? '没有自动重派。' : '') + '继续时会先核对已做的部分，不重做。',
      actions: [
        {
          label: unfinishedWorker(r) ? '核对原委托并继续' : '从这里继续',
          primary: true,
          run: () =>
            a.confirmed ? research(a.id) : converse(a.id, '请根据刚才的要求重新提出调研约定。'),
        },
        look,
      ],
    }
  if (r.proposal)
    return {
      tone: 'red',
      title: '约定要修改，等你确认',
      detail,
      actions: [
        { label: '确认修订并继续', primary: true, run: () => confirmAmendment(a.id) },
        { label: '看改了什么', run: openAffair(a) },
      ],
    }
  if (!a.confirmed && r.phase === 'ready' && r.plan)
    return {
      tone: 'red',
      title: '约定写好了，等你确认',
      detail: '确认即授权，约定内的步骤不再逐项问你',
      actions: [
        { label: '确认约定，开始', primary: true, run: () => confirmResearch(a) },
        { label: '先看约定', run: openAffair(a) },
      ],
    }
  if (r.phase === 'decide' && r.block) {
    const b = r.block
    const actions: QuickAction[] = []
    if (b.kind === 'rounds')
      actions.push({
        label: '按原来源再查一轮',
        primary: true,
        run: () => continueSameSources(a.id),
      })
    if (b.kind === 'request')
      actions.push({ label: '按原约定继续', run: () => continueSameSources(a.id) })
    // Going online needs a check of this machine; that choice stays in the affair.
    if (b.proposal && !b.proposal.web)
      actions.push({
        label: '扩大来源',
        primary: b.kind === 'sources',
        hint: 'Bot 写好修改稿，你确认后才生效',
        run: () => proposeSources(a.id),
      })
    if (b.kind !== 'request')
      actions.push({ label: '按现有证据交付', run: () => deliverPartial(a.id) })
    actions.push({ label: '去拍板', primary: !actions.some((x) => x.primary), run: openAffair(a) })
    return { tone: 'red', title: '卡住了，等你拍板', detail, actions }
  }
  const skip = pendingSkips(r)[0]
  if (skip)
    return {
      tone: 'red',
      title: '想读一个约定外的文件',
      detail: fileName(skip.path) + (skip.affects ? ' · ' + skip.affects : ''),
      actions: [
        {
          label: '允许读取',
          primary: !!skip.required,
          hint: '只读、仅此文件、仅本事务',
          run: () => grantSkip(a.id, skip.id),
        },
        ...(skip.required ? [] : [{ label: '不需要', run: () => declineSkip(a.id, skip.id) }]),
        look,
      ],
    }
  if (r.phase === 'done')
    return {
      tone: 'gray',
      title: state,
      detail,
      actions: a.directory?.reportFile
        ? [{ label: '打开报告', primary: true, run: () => openReport(a) }]
        : [look],
    }
  return null
}

/** The ask's buttons. Each click runs one runtime command; its error shows under the buttons. */
export function QuickActions({ actions }: { actions: QuickAction[] }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <div className="own-quick" onClick={(e) => e.stopPropagation()}>
      {actions.map((x) => (
        <button
          key={x.label}
          className={x.primary ? 'own-primary' : ''}
          title={x.hint}
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setError('')
            void Promise.resolve()
              .then(x.run)
              .catch((e) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setBusy(false))
          }}
        >
          {x.label}
        </button>
      ))}
      {error && (
        <small role="alert" className="own-quick-error">
          {error}
        </small>
      )}
    </div>
  )
}
