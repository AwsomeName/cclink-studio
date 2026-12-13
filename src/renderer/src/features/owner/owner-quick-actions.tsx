import { useState } from 'react'
import type { AffairPresentation, PresentationAction } from '@shared/owner/affair-presentation'
import { citationPlace, sourceLabel } from '@shared/owner/research'
import { useAgentStore } from '../../stores/agent-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'
import { ownerDeskConversation } from '@shared/owner/profile'
import { dispatch, session } from './owner-agent'
import { brief, verify, type Affair } from './affair'
import {
  acceptDirectory,
  decideDeskRevision,
  retryDirectory,
  useOwners,
  useSavedDirectory,
} from './owner-store'
import { collectOwnerDiagnostics } from './owner-diagnostics'
import { recheckHomes } from './home-locations'
import { openOwnerBoard, openOwnerAffair, discussAffair, newAffairFor } from './owner-workbench'
import { pauseAffair, resumeAffair } from './owner-affair-actions'
import { useOwnerView } from './owner-view-store'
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
  withdrawProposal,
  workSnapshot,
} from './research-work'

export type QuickAction = {
  label: string
  id?: string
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
  else if (a.research)
    useOwnerView.getState().open(a.id, { kind: 'step', key: 'deliver', title: '交付报告' })
  useOwnerView.getState().showSection(a.id, 'report')
}

export async function exportReport(a: Affair) {
  const r = a.research
  const target = await window.cclinkStudio.dialog.showSaveDialog({
    title: '导出报告',
    defaultPath: a.directory?.reportFile?.split('/').at(-1) ?? '交付报告.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })
  if (!target.filePath || target.canceled) return
  const content = r?.report
    ? [
        '# ' + a.title,
        ...(r.report.gaps ?? []).map((g) => '未完成：' + g.text + ' · ' + g.why),
        r.report.conclusion,
        ...r.report.items.map(
          (v) =>
            '## ' +
            sourceLabel(r.plan, v.repo, r.files) +
            '\n\n' +
            v.finding +
            '\n\n> ' +
            v.quote +
            '\n\n' +
            citationPlace(r, v),
        ),
      ].join('\n\n')
    : brief(a)
  await window.cclinkStudio.fs.saveMarkdownDocumentAs({ targetPath: target.filePath, content })
}

async function runAction(a: Affair, cmd: PresentationAction) {
  const id = a.id
  switch (cmd.kind) {
    case 'selectAgentExcerpts':
    case 'selectLocalExcerpts': {
      const current = useOwners.getState().items.find((item) => item.id === id)
      if (!current || current.research || current.attempt || current.result)
        throw Error('摘录状态已变化')
      const method = cmd.kind === 'selectAgentExcerpts' ? 'agent' : 'local'
      const complete = current.sources.every((source) => source.text.trim())
      const result =
        method === 'local' && complete
          ? verify(
              current,
              current.sources.map((s, i) => ({ index: i + 1, quote: s.text.trim().slice(0, 500) })),
            )
          : null
      const next: Affair = { ...current, confirmed: true, method, issue: '', result }
      if (!useOwners.getState().save(next)) throw Error('摘录未保存')
      if (method === 'agent' && complete) await dispatch(next)
      return
    }
    case 'newAffair':
      return newAffairFor(null)
    case 'retrySave':
      return retryDirectory(id)
    case 'loadSaved':
      return useSavedDirectory(id)
    case 'diagnostics': {
      const w = workSnapshot()
      const worker = Object.entries(useAgentStore.getState().conversations).some(
        ([key, c]) => key.startsWith('owner-' + id + '-') && c.loading,
      )
      return copyTextToClipboard(
        await collectOwnerDiagnostics(a, w.busy.includes(id) || !!w.answering[id], worker),
      )
    }
    case 'repairHome':
    case 'assign':
    case 'reassign':
    case 'folders':
    case 'excerpt':
    case 'log':
      openOwnerAffair(id)
      if (cmd.kind === 'log') useOwnerView.getState().setPanel('log')
      return useOwnerView.getState().showSection(id, cmd.kind)
    case 'personalHome':
      acceptDirectory(await window.cclinkStudio.ownerDirectories.setHome(id, { kind: 'personal' }))
      return recheckHomes()
    case 'allow':
    case 'deny':
      await window.cclinkStudio.agent.resolveToolConfirmation(
        cmd.target!,
        cmd.kind === 'allow',
        false,
      )
      useAgentStore.getState().removePendingConfirmation(cmd.target!)
      if (a.ownerId)
        useAgentStore
          .getState()
          .addSystemMessage(
            (cmd.kind === 'allow' ? '已允许本次操作' : '已拒绝本次操作') + ' · ' + a.title,
            ownerDeskConversation(a.ownerId),
          )
      return
    case 'stopExcerpt': {
      const result = await createConversationRunController({
        conversationId: session(a, 'a'),
      }).abort()
      if (result.status === 'failed') throw Error(result.error)
      return
    }
    case 'pause':
      return pauseAffair(a)
    case 'resume':
      return resumeAffair(a)
    case 'ownerBoard':
      return openOwnerBoard(a.ownerId!)
    case 'confirm':
      return confirmResearch(a)
    case 'acceptDesk':
    case 'rejectDesk':
      return decideDeskRevision(a, cmd.kind === 'acceptDesk')
    case 'acceptRevision':
      return confirmAmendment(id, a.directory?.revision)
    case 'withdraw':
      return withdrawProposal(id, a.directory?.revision)
    case 'discuss':
      return discussAffair(id)
    case 'closeDelivery':
      return window.cclinkStudio.ownerProfiles.resolveBlocker(
        a.ownerId!,
        a.id,
        a.directory!.revision,
        null,
      )
    case 'followUp':
      return discussAffair(id, '补充来源并补查报告缺口：')
    case 'sources':
      if (a.research?.block?.proposal?.web) {
        const web = await window.cclinkStudio.ownerWeb.status()
        if (!web.ready) throw Error(web.reason || '联网搜索服务未就绪')
      }
      return proposeSources(id)
    case 'continue':
      return continueSameSources(id)
    case 'grant':
      return grantSkip(id, cmd.target!)
    case 'decline':
      return declineSkip(id, cmd.target!)
    case 'partial':
      return deliverPartial(id)
    case 'recover':
      return research(id)
    case 'restart':
      return research(id, true)
    case 'redraft':
      return converse(id, '请重新拟定方案，保留我的验收要求。')
    case 'draft':
      return converse(id, a.research?.chat.length ? '请根据我的要求生成方案草稿。' : a.goal)
    case 'report':
      return openReport(a)
    case 'export':
      return exportReport(a)
  }
}

export function presentationActions(a: Affair, p: AffairPresentation): QuickAction[] {
  return [p.primaryAction, p.secondaryAction].flatMap((cmd, i) =>
    cmd
      ? [
          {
            id: [a.id, cmd.kind, cmd.target, a.directory?.deskRevision?.id].join('/'),
            label: cmd.label,
            primary: i === 0,
            run: () => runAction(a, cmd),
          },
        ]
      : [],
  )
}

export function affairAsk(a: Affair, p: AffairPresentation): AffairAsk | null {
  if (!p.blockedOnYou && p.group !== 'done') return null
  return {
    tone: p.blockedOnYou ? 'red' : 'gray',
    title: p.label,
    detail: [p.summary, ...p.evidence].join(' · '),
    actions: presentationActions(a, p),
  }
}

/** The ask's buttons. Each click runs one runtime command; its error shows under the buttons. */
export function QuickActions({ actions }: { actions: QuickAction[] }) {
  // A long-running confirm or converse must never lock the next Pause or permission button.
  return <ActionButtons key={actions.map((x) => x.id ?? x.label).join('|')} actions={actions} />
}

function ActionButtons({ actions }: { actions: QuickAction[] }) {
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
