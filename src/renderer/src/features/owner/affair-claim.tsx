import { NewBotOptions, creationLevel } from './new-bot-options'
import React from 'react'
import { sameHome, type HomeLocation } from '@shared/owner/affair'
import type { OwnerProfile } from '@shared/owner/profile'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import type { Affair } from './affair'
import { homeMatches, homeOf, homePath, homeTitle } from './affair-home'
import { createBotNow } from './bot-create'
import { assignAffair } from './owner-affair-actions'
import { loadDirectories } from './owner-store'
import { affairTitle } from './owner-workbench'

/** Claims a legacy affair for an active Owner (ADR 0038 §7). */
export function AffairClaim({
  a,
  owners,
  workspace,
  spaces,
  at,
  notify,
}: {
  a: Affair
  owners: OwnerProfile[]
  workspace: WorkspaceRef
  spaces: FixedSpaces | null
  at?: HomeLocation
  notify: (m: string) => void
}) {
  const [busy, setBusy] = React.useState(false)
  if (!a.directory) return null
  const home = homeOf(a)
  if (home.kind === 'remote') return <small>远程项目暂不支持本地 Bot 认领</small>
  if (!homeMatches(home, workspace, spaces, at)) {
    const path = homePath(home, spaces, at)
    if (!path) return <small>{homeTitle(home, at)} · 项目不可用</small>
    return (
      <button
        type="button"
        className="own-link"
        disabled={busy}
        onClick={async (e) => {
          e.stopPropagation()
          setBusy(true)
          try {
            await openWorkspaceRef({ kind: 'local', path })
          } catch (err) {
            notify('切换项目失败：' + (err instanceof Error ? err.message : String(err)))
          } finally {
            setBusy(false)
          }
        }}
      >
        切到「{homeTitle(home, at)}」再认领
      </button>
    )
  }
  return (
    <select
      className="own-tree-claim"
      aria-label={'认领 ' + affairTitle(a)}
      value=""
      disabled={busy}
      onClick={(e) => e.stopPropagation()}
      onChange={async (e) => {
        const ownerId = e.target.value
        if (!ownerId) return
        setBusy(true)
        try {
          // 新建 Bot is one click: a generated name and avatar, then it claims this affair.
          const level = creationLevel(ownerId)
          const owner = level
            ? await createBotNow(home, level)
            : owners.find((p) => p.id === ownerId)
          await assignAffair(a.id, owner?.id ?? ownerId, a.directory!.revision)
          notify('已认领给 ' + (owner?.name ?? 'Bot'))
        } catch (err) {
          notify('认领失败：' + (err instanceof Error ? err.message : String(err)))
          await loadDirectories()
        } finally {
          setBusy(false)
        }
      }}
    >
      <option value="">认领给…</option>
      {owners
        .filter((p) => sameHome(a.workspaceHome, p.workspaceHome))
        .map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      <NewBotOptions />
    </select>
  )
}
